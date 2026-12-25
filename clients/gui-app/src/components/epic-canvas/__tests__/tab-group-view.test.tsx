import { createChatRequestSchemaV16 } from "@traycer/protocol/host/epic/unary-schemas";
import {
  acceptedCreateOpenAck,
  createQueuedEpicRequesterForIdentity,
  writeOpen,
} from "@/hooks/epic/__tests__/queued-epic-create-fixture";
import {
  HostRequestAbortedError,
  mayHaveReachedHost,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { CloudChatTranscriptState } from "@/hooks/chats/use-cloud-chat-transcript";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  type RenderResult,
  screen,
  waitFor,
} from "@testing-library/react";
import { toast } from "sonner";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type MockInstance,
} from "vitest";
import {
  Profiler,
  useLayoutEffect,
  type ComponentProps,
  type ReactNode,
} from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { buildProviderRouterSource } from "@/providers/__tests__/keybinding-router-source";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import {
  beginChatLiveMove,
  resetChatLiveMovesForTests,
} from "@/lib/chats/chat-live-move-state";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { IHostDirectoryService } from "@traycer-clients/shared/host-client/host-runtime";
import { listedCloneComputer } from "../renderers/__tests__/listed-clone-wire-test-support";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import {
  bindAccountPreferences,
  boundAccountPreferences,
} from "@/lib/persist/preference-storage";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  createReferenceHost,
  createReferenceHostClient,
  referencedAgent,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import {
  __resetChatOpenExpectationsForTests,
  markChatOpenExpectationChecked,
  markChatOpenInstanceMatched,
  readChatOpenExpectation,
  installChatOpenExpectation,
  chatPlacementAuthority,
  type ChatOpenAddress,
} from "@/lib/chats/chat-open-expectations";
import type {
  ChatOpenExpectation,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatLoadRangeRequest } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { HOST_OLDER_THAN_DATA_FATAL_CODE } from "@traycer/protocol/host/store-formats";

import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type { ChatOwnerPoolState } from "@/lib/chats/chat-owner-pool-state";
import { retryClosedChatSessions } from "@/lib/chats/chat-session-wake-retry";
import type { ChatSessionAddress } from "@/stores/chats/session-registry";
import {
  hostRefusesEpicStore,
  recordHostOlderThanDataRefusal,
  resetHostOlderThanDataRefusalsForTests,
} from "@/lib/chats/host-older-than-data-refusals";
import { AGENT_NOT_IDENTIFIED_NOTICE } from "@/components/chat/located-agent-open";
import {
  CHAT_EXPECTATION_MISMATCH_CODE,
  CHAT_EXPECTATION_UNCONFIRMED_CODE,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatServing } from "@traycer/protocol/host/chat-serving/index";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import type { ChatServingKey } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  poolEntry,
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { ChatServingWitnessContext } from "@/lib/chats/chat-serving-witness";
import type { RetainingChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { TabGroupView } from "@/components/epic-canvas/canvas/tab-group-view";
import {
  notePersonTileOpening,
  takePersonTileOpening,
} from "@/lib/browser-view/tiles/person-tile-opening";
import { KeybindingProvider } from "@/providers/keybinding-provider";
import { getDefaultBindings } from "@/lib/keybindings/actions";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { paneActivationDeferProps } from "@/components/epic-canvas/pane-activation";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  flashPaneOf,
  outlinePaneOf,
  usePaneEmphasisStore,
} from "@/stores/epics/canvas/pane-emphasis-store";
import {
  setTileVideoFloating,
  useFloatingVideoTilesStore,
} from "@/stores/epics/canvas/floating-video-tiles-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import {
  WORKSPACE_FILE_TAB_KIND,
  type EpicCanvasTileRef,
  type EpicArtifactRef,
  type PublishedChatTileRef,
  type TilePane,
  type WorkspaceFileRef,
} from "@/stores/epics/canvas/types";
import { useFileTreeRevealStore } from "@/stores/file-tree/file-tree-reveal-store";
import { captureAccountWriteLifetime } from "@/lib/persist/preference-storage";
import { makeSimulatorTileRef } from "@/stores/epics/canvas/tile-schema/simulator-tile";
import { useSidebarNodeRevealStore } from "@/stores/epics/sidebar-node-reveal-store";
import { useEpicLeftPanelStore } from "@/stores/epics/left-panel-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import {
  tabSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabStripProps } from "@/components/epic-canvas/canvas/tab-strip";
import type { TabRef } from "@/stores/tabs/types";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import {
  HOSTED_TILE_INSTANCE_ID_ATTRIBUTE,
  HOSTED_TILE_PANE_ID_ATTRIBUTE,
  HOSTED_TILE_VIEW_TAB_ID_ATTRIBUTE,
} from "@/components/epic-canvas/surface-host/hosted-tile-dom";
import {
  isChatRemoteDeleted,
  resetChatRemoteDeletionRegistryForTesting,
} from "@/components/epic-canvas/surface-host/remote-deleted-chat-registry";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { indexPinOf } from "@/stores/epics/artifact-index/artifact-index-store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { indexSessionOnLane } from "@/stores/epics/artifact-index/test-support/index-session-on-lane";
import {
  ArtifactIndexDisplaySessionContext,
  ArtifactIndexSessionContext,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import {
  getTileSurfaceMembership,
  resetTileSurfaceMembershipForTesting,
} from "@/components/epic-canvas/surface-host/tile-surface-membership";
import {
  getTileSurfaceEnvironment,
  publishTileSurfaceEnvironment,
  resetTileSurfaceEnvironmentRegistryForTesting,
} from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import { buildSyntheticTileSurfaceEnvironment } from "@/components/epic-canvas/surface-host/__tests__/synthetic-tile-surface-fixture";
import {
  EpicSessionPresentationContext,
  EpicSessionContext,
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
  warmEpicAtHost,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { markRenameInFlight } from "@/stores/epics/open-epic/rename-in-flight";
import { readyHost } from "@/lib/chats/__tests__/mounted-surface-fixtures";
import {
  readChatTileSurfaceOwner,
  useChatTileCopySurface,
  useChatTileLiveSurface,
  useChatTileSurfaceRevision,
} from "@/lib/chats/chat-tile-surface-owner";
import { epicTerminalUiIdentityKey } from "@/lib/terminals/pending-create-identity";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

vi.mock("@/hooks/terminal/use-epic-terminal-authority", () => ({
  useEpicTerminalAuthority: () => ({
    capability: "legacy",
    projection: undefined,
    viewModel: null,
    canMutate: false,
    migrationPending: false,
    rename: { mutate: vi.fn() },
  }),
}));

const VIEW_TAB_ID = "view-tab-1";
let canvasCloneWire: {
  readonly spine: HostClient<HostRpcRegistry>;
  readonly directory: IHostDirectoryService;
  readonly hostId: string;
} | null = null;

let canvasPublishedRead: CloudChatTranscriptState | null = null;

vi.mock("@/hooks/chats/use-cloud-chat-transcript", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/chats/use-cloud-chat-transcript")
    >();
  return {
    ...actual,
    useCloudChatTranscript: (
      args: Parameters<typeof actual.useCloudChatTranscript>[0],
    ) => canvasPublishedRead ?? actual.useCloudChatTranscript(args),
  };
});

// The `use-cloud-chat-queries` mock below spreads `...actual`, so
// `useCloudChatHasCloudAuthorization` / `cloudChatListAuthorizesRecordSweep` /
// `isCloudChatListSettled` resolve to the REAL implementations, which read
// the real (module-scope) `useAuthStore`. Stage `signed-in` for the whole
// file so the remote-deletion / published-copy-fallback paths that depend on
// cloud authorization behave as they do for an authorized session; the real
// store otherwise defaults to `signed-out`.
beforeEach(() => {
  useAuthStore.setState({ status: "signed-in" });
  lastSeed = null;
});

afterEach(() => {
  useAuthStore.setState({ status: "signed-out" });
});

interface TestState {
  readonly mounts: Map<string, number>;
  readonly unmounts: Map<string, number>;
  readonly renderedTileRefs: Map<string, EpicCanvasTileRef>;
  readonly deferredClicks: Map<string, number>;
  readonly deferredRemovalClicks: Map<string, number>;
  readonly closeAutoFocusGuards: Map<string, (event: Event) => void>;
  /**
   * When an artifact id is listed here, `useEpicArtifact` returns `null` so
   * `computeIsRemoteDeleted` can fire (snapshot loaded + no live projection).
   */
  readonly missingArtifactIds: Set<string>;
  /** Projection rows `useEpicArtifact` answers for an id, over both the
   * default row and `missingArtifactIds`. */
  readonly artifactRows: Map<
    string,
    { readonly userId: string; readonly hostId: string }
  >;
  /**
   * Controllable stand-in for `STABLE_TILE_SURFACE_HOST_ENABLED`. A getter
   * mock keeps the live ESM binding fresh on every `surfaceOwnerFor` call
   * without `vi.resetModules()` (which would re-instantiate the canvas store
   * and desync the static `useEpicCanvasStore` import this file seeds).
   */
  stableTileSurfaceHostEnabled: boolean;
  permissionRole: "owner" | "viewer" | null;
  touchedTabOwners: Set<string> | null;
  /** Every draw of a pane's tab strip, for whatever reason it was drawn. */
  stripDraws: number;
  readonly chatRenameRequests: Array<{
    readonly epicId: string;
    readonly chatId: string;
    readonly title: string;
    readonly hostId: string;
  }>;
  captureChatRename: boolean;
  /**
   * Per-host reachability answered by the `useHostReachability` mock.
   * Unlisted hosts answer "reachable", which keeps every pre-existing
   * fixture on the live render path.
   */
  readonly unreachableHostIds: Set<string>;
  /** Value the `useAddressableHostId` mock returns; null matches the
   * provider-less default the older fixtures render under. */
  sessionHostId: string | null;
  /** Per-chat `fatalClose.code` the `useExistingChatSessionClosure` mock
   * answers; unlisted chat ids answer `null` (no fatal close observed). */
  readonly fatalCloseCodeByChatId: Map<string, string>;
  /** Per-chat full `fatalClose` the same mock answers while the open
   * expectation still holds the token it names: a reissued expectation
   * rebuilds the session, which has no fatal close. */
  readonly fatalCloseByChatId: Map<
    string,
    { readonly token: string; readonly details: FatalErrorDetails }
  >;
  /** Chat ids the `useCloudChatList` mock answers as present
   * (the same-host cloud-known exemption). */
  readonly cloudKnownChatIds: Set<string>;
  /** Rows the same mock lists after the viewer's own. */
  readonly otherCloudRows: CloudChatSummary[];
  /** The list's `refetch`. */
  refetchCloudChats: () => Promise<void>;
  /** The one host `fatalCloseCodeByChatId` speaks for; null speaks for any. */
  fatalCloseHostId: string | null;
  /** Rows a query holds in its cache and still returns as `data` while its
   * `enabled` flag is false, as a disabled React Query does; `null` holds none. */
  retainedCloudRows: CloudChatSummary[] | null;
  /** The client `useEpicSessionHostClient` answers; null as a suite with no
   * host runtime has always seen. */
  sessionHostClient: HostClient<HostRpcRegistry> | null;
  /** Collaborators' rows the same mock lists: chat id to its owner host. */
  readonly collaboratorChatHostById: Map<string, string>;
  /** Whether the cloud list is still resolving, answered, or failed. */
  cloudListState: "pending" | "success" | "error" | "unsupported";
  /** Whether `epic.listChatRecords` has answered for this epic session. */
  chatRecordListAuthoritative: boolean;
  /**
   * Per-chat record-plane retraction, as `useEpicChatRetraction` reads it off
   * `OpenEpicState.chatRetractions` (multi-host-chats record layer). Unlisted
   * chats answer `null` - no removal delta seen - which is every pre-existing
   * fixture in this file.
   */
  readonly chatRetractionByChatId: Map<
    string,
    Readonly<
      Record<
        string,
        "deleted" | "revoked" | Readonly<Record<string, "deleted" | "revoked">>
      >
    >
  >;
  /** Directory rows the `useHostDirectoryEntry` mock answers; unlisted hosts
   * answer `null`, as a suite with no host runtime has always seen. */
  readonly directoryEntries: Map<string, HostDirectoryEntry>;
  /** Whether this process's tier plan names a pool (a team build). */
  poolConfigured: boolean;
  projectedOwnerUserId: string;
  useActualChatSessionRegistry: boolean;
  /** The owner-pool state `useChatOwnerPoolState` answers; null answers the real one. */
  ownerPoolState: ChatOwnerPoolState | null;
  /** The key a chat tile's binding recorded, where a test stands one in for the real record. */
  readonly tileSessionAddresses: Map<string, ChatSessionAddress>;
}

const testState = vi.hoisted((): TestState => ({
  mounts: new Map(),
  unmounts: new Map(),
  renderedTileRefs: new Map(),
  deferredClicks: new Map(),
  deferredRemovalClicks: new Map(),
  closeAutoFocusGuards: new Map(),
  missingArtifactIds: new Set(),
  artifactRows: new Map(),
  stableTileSurfaceHostEnabled: false,
  permissionRole: "owner",
  touchedTabOwners: null,
  stripDraws: 0,
  chatRenameRequests: [],
  captureChatRename: false,
  unreachableHostIds: new Set(),
  sessionHostId: null,
  fatalCloseCodeByChatId: new Map(),
  fatalCloseByChatId: new Map(),
  cloudKnownChatIds: new Set(),
  otherCloudRows: [],
  refetchCloudChats: () => Promise.resolve(),
  fatalCloseHostId: null,
  retainedCloudRows: null,
  sessionHostClient: null,
  collaboratorChatHostById: new Map(),
  cloudListState: "success",
  chatRecordListAuthoritative: true,
  chatRetractionByChatId: new Map(),
  directoryEntries: new Map(),
  poolConfigured: false,
  projectedOwnerUserId: "user-1",
  useActualChatSessionRegistry: false,
  ownerPoolState: null,
  tileSessionAddresses: new Map(),
}));

// This suite renders without a host runtime, which the real hook requires:
// the serving witness reads the chat host's row through it.
vi.mock("@/hooks/host/use-host-directory-entry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-directory-entry")
  >()),
  useHostDirectoryEntry: (hostId: string | null) =>
    hostId === null ? null : (testState.directoryEntries.get(hostId) ?? null),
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
      readProcessHostRpcTierPlan: () =>
        testState.poolConfigured
          ? actual.createHostRpcTierPlan(poolEntry)
          : actual.readProcessHostRpcTierPlan(),
    };
  },
);

vi.mock(
  "@/components/epic-canvas/surface-host/stable-tile-surface-host-switch",
  () => ({
    get STABLE_TILE_SURFACE_HOST_ENABLED() {
      return testState.stableTileSurfaceHostEnabled;
    },
  }),
);

vi.mock("@dnd-kit/core", () => ({
  useDraggable: () => ({
    setNodeRef: () => undefined,
    listeners: undefined,
    isDragging: false,
  }),
  useDroppable: () => ({ setNodeRef: () => undefined }),
}));

vi.mock("@/components/epic-canvas/canvas/tab-strip", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/components/epic-canvas/canvas/tab-strip")
    >();
  // Called and not handed on as an element: its hooks are then this
  // component's own, and what draws the strip from inside counts too.
  const drawStrip = actual.TabStrip;
  return {
    ...actual,
    TabStrip: (props: TabStripProps) => {
      testState.stripDraws += 1;
      return drawStrip(props);
    },
  };
});

vi.mock("@/components/epic-canvas/canvas/pane-opener", () => ({
  PaneOpener: () => null,
}));
vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/epic/use-epic-chat-mutations")
    >();
  const recordRename = (input: TestState["chatRenameRequests"][number]) => {
    testState.chatRenameRequests.push(input);
    return Promise.resolve({ updated: true });
  };
  return {
    ...actual,
    useEpicRenameChat: () => {
      const mutation = actual.useEpicRenameChat();
      return testState.captureChatRename
        ? { ...mutation, mutateAsync: recordRename }
        : mutation;
    },
  };
});
vi.mock("@/stores/epics/canvas/store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/epics/canvas/store")>();
  return {
    ...actual,
    useTabActivation: (
      tabId: string | undefined,
      paneId: string,
      tileTabId: string,
    ) => {
      testState.touchedTabOwners?.add(tileTabId);
      return actual.useTabActivation(tabId, paneId, tileTabId);
    },
  };
});

// A thread's tab reads its name from the task's records, which only an open
// Epic session holds; the canvas mounts the strip only under one. Most trees
// here mount no session, and none opens a thread, so the task holds no chats.
vi.mock("@/hooks/use-epic-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-epic-store")>()),
  useEpicStore: <T,>(
    selector: (state: {
      readonly chats: { readonly byId: Record<string, never> };
    }) => T,
  ): T => selector({ chats: { byId: {} } }),
}));

vi.mock("@/components/epic-canvas/canvas/browser-tab-presentation", () => ({
  useBrowserTabPresentation: () => null,
}));

// TabItem resolves the tab's bound-host client for terminal renames; these
// tests render outside a <HostRuntimeProvider>, so stub the host seam.
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-client-for-host-id")
    >();
  return {
    ...actual,
    useHostClientForHostId: (hostId: string | null) =>
      canvasCloneWire === null || hostId === null
        ? null
        : canvasCloneWire.spine.createRequesterForHostId(hostId),
    useHostDirectoryEntryForHostId: (hostId: string | null) =>
      canvasPublishedRead === null
        ? actual.useHostDirectoryEntryForHostId(hostId)
        : (testState.directoryEntries.get(hostId ?? "") ?? null),
  };
});

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostBinding: () =>
      canvasCloneWire === null
        ? actual.useHostBinding()
        : {
            directory: canvasCloneWire.directory,
            hostClient: canvasCloneWire.spine,
          },
    useHostDirectory: () =>
      canvasCloneWire === null
        ? actual.useHostDirectory()
        : canvasCloneWire.directory,
  };
});

vi.mock("@/hooks/host/use-effective-host-id", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-effective-host-id")>();
  return {
    ...actual,
    useEffectiveHostId: () =>
      canvasCloneWire === null
        ? actual.useEffectiveHostId()
        : canvasCloneWire.hostId,
    useDerivedEffectiveHostId: () =>
      canvasCloneWire === null
        ? actual.useDerivedEffectiveHostId()
        : canvasCloneWire.hostId,
  };
});

vi.mock(
  "@/hooks/epic/use-epic-nested-focus-navigation",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/epic/use-epic-nested-focus-navigation")
      >();
    return {
      ...actual,
      useEpicNestedFocusNavigation: () =>
        canvasCloneWire === null
          ? actual.useEpicNestedFocusNavigation()
          : vi.fn(),
    };
  },
);
vi.mock("@/hooks/epic/use-epic-tile-navigation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/epic/use-epic-tile-navigation")
    >();
  return {
    ...actual,
    useEpicTileNavigation: () =>
      canvasCloneWire === null
        ? actual.useEpicTileNavigation()
        : { openTile: vi.fn() },
  };
});

vi.mock("@/hooks/sandboxes/use-chat-sandbox-state", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/sandboxes/use-chat-sandbox-state")
    >();
  return {
    ...actual,
    useChatSandboxState: (
      ...args: Parameters<typeof actual.useChatSandboxState>
    ) =>
      canvasCloneWire === null
        ? actual.useChatSandboxState(...args)
        : { kind: "none" },
  };
});

vi.mock("@/hooks/terminal/use-terminal-rename-for-mutation", () => ({
  useTerminalRenameFor: () => ({ mutate: () => undefined }),
}));

vi.mock(
  "@/hooks/notifications/use-host-notification-indicators-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/notifications/use-host-notification-indicators-query")
    >()),
    useHostNotificationIndicators: () => ({
      data: { epics: {}, chats: {} },
      copy: { kind: "released" as const },
      isPending: false,
      isFetching: false,
      error: null,
      refetch: () => Promise.resolve(),
    }),
  }),
);

const taskSelection = vi.hoisted(() => ({ enabled: false }));

vi.mock("@traycer-clients/shared/host-transport/task-state-selection", () => ({
  get TASK_STATE_SELECTION_SUPPORTED() {
    return taskSelection.enabled;
  },
}));

vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  return {
    useChatById: () => null,
    // `userId` present so the published-copy fallback can derive the chat's
    // owner from the projection, the way the live store shape provides it.
    useEpicArtifact: (id: string) => {
      const row = testState.artifactRows.get(id);
      if (row !== undefined) return { id, ...row };
      return testState.missingArtifactIds.has(id)
        ? null
        : {
            id,
            userId: testState.projectedOwnerUserId,
            hostId: CHAT.hostId,
          };
    },
    useEpicChatRetraction: (
      chatId: string | null,
      hostId: string,
      ownerUserId: string | null,
    ) => {
      if (chatId === null) return null;
      const entry = testState.chatRetractionByChatId.get(chatId)?.[hostId];
      if (entry === undefined) return null;
      if (typeof entry === "string") return entry;
      if (ownerUserId !== null) {
        return Object.hasOwn(entry, ownerUserId) ? entry[ownerUserId] : null;
      }
      const reasons = Object.values(entry);
      return reasons.length === 1 ? reasons[0] : null;
    },
    useEpicTabDisplayTitle: (node: { readonly name: string }) => ({
      display: node.name,
      saveable: node.name,
    }),
    useEpicLiveArtifactTitleGenerating: () => false,
    useEpicPermissionRole: () => testState.permissionRole,
    useEpicSnapshotLoaded: () => true,
    useEpicChatRecordListAuthoritative: () =>
      testState.chatRecordListAuthoritative,
    useRegisteredEpicActiveAgentIds: () => new Set<string>(),
    useRegisteredEpicNodeArchived: () => false,
    useRegisteredEpicFileArtifactViewer: () => null,
    useEpicAgentActivityTiers: () => new Map<string, false>(),
    useRegisteredEpicAgentActivityTiers:
      actual.useRegisteredEpicAgentActivityTiers,
    useRegisteredEpicPermissionRole: () => testState.permissionRole,
  };
});

vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/registries/chat-session-registry")
    >();
  return {
    ...actual,
    getChatSessionRegistry: () =>
      testState.useActualChatSessionRegistry
        ? actual.getChatSessionRegistry()
        : {
            listHandles: () => [],
            subscribe: () => () => undefined,
          },
    useExistingChatSessionHandle: (
      ...args: Parameters<typeof actual.useExistingChatSessionHandle>
    ) =>
      testState.useActualChatSessionRegistry
        ? actual.useExistingChatSessionHandle(...args)
        : null,
    useChatSessionHandle: () => null,
    useChatTileSessionBinding: () => ({
      binding: null,
      retryOwnerProbe: null,
      hostRefuses: false,
    }),
    // What the tile's own binding recorded (the registry's suite proves the
    // binding records it) stands in for the record where a test names one;
    // every other tile reads the real record, which holds nothing here.
    useTileSessionAddress: (instanceId: string) => {
      const recorded = actual.useTileSessionAddress(instanceId);
      return testState.tileSessionAddresses.get(instanceId) ?? recorded;
    },
    useExistingChatSessionClosure: (
      ...args: Parameters<typeof actual.useExistingChatSessionClosure>
    ) => {
      if (testState.useActualChatSessionRegistry) {
        return actual.useExistingChatSessionClosure(...args);
      }
      const [epicId, chat, hostId] = args;
      const chatId = typeof chat === "string" ? chat : chat.chatId;
      const full = testState.fatalCloseByChatId.get(chatId);
      const code = testState.fatalCloseCodeByChatId.get(chatId);
      let fatalClose: FatalErrorDetails | null = null;
      if (hostId !== null && full !== undefined) {
        const held = readChatOpenExpectation({ epicId, chatId, hostId });
        if (held?.token === full.token) fatalClose = full.details;
      } else if (
        hostId !== null &&
        code !== undefined &&
        (testState.fatalCloseHostId ?? hostId) === hostId
      ) {
        fatalClose = {
          code,
          reason: code,
          incompatibleMethods: null,
          upgradeGuidance: null,
        };
      }
      return { fatalClose, poolIdentityMismatch: false };
    },
  };
});

vi.mock("@/lib/chats/chat-owner-pool-state", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/chats/chat-owner-pool-state")>();
  return {
    ...actual,
    readChatOwnerPoolState: (
      ...args: Parameters<typeof actual.readChatOwnerPoolState>
    ) => testState.ownerPoolState ?? actual.readChatOwnerPoolState(...args),
    useChatOwnerPoolState: (hostId: string | null) => {
      const real = actual.useChatOwnerPoolState(hostId);
      return testState.ownerPoolState ?? real;
    },
  };
});

// ActiveTabBody's published-copy fallback reads reachability and the canvas host
// through these two hook seams. Stubbed at the hook boundary (not their query
// internals) so this provider-less suite can flip a bound host dead per test.
vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/agent/use-host-reachability")
  >()),
  useHostReachability: (hostId: string) => ({
    status: testState.unreachableHostIds.has(hostId)
      ? "unreachable"
      : "reachable",
    hostLabel: hostId,
  }),
  resolvedHostLabel: (r: { status: string; hostLabel: string | null }) =>
    r.status === "checking" ? null : r.hostLabel,
}));

// The host whose PROJECTION the record gate judges refs against - the Epic
// session's (the canvas host), not the app-wide one this suite used to seed.
// `testState.sessionHostId` is that input; "same host" in the arms below
// means "same as the session".
vi.mock("@/components/epic-canvas/hooks/use-canvas-host-id", () => ({
  useCanvasHostId: () => testState.sessionHostId,
}));

// The same-host cloud-known exemption reads the cloud list on the
// Epic session's client - stubbed at the same hook boundary as the pair
// above, for the same reason (provider-less suite).
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => testState.sessionHostClient,
}));

// Rows are built as WHOLE `CloudChatSummary` values, not as the subset the
// consumer happened to read when this stub was written. `tab-group-view`'s
// same-host arm reads `isOwnedByViewer` as well as `identity`, and a stub
// that enumerates fields answers `undefined` for the ones it forgot - which
// a boolean predicate reads as "not the viewer's", silently withdrawing the
// substitution this suite exists to assert. The return annotation is the
// gate: the next field the row gains fails `compile` here instead of
// quietly turning these tests red in CI.
function cloudRow(
  chatId: string,
  ownerUserId: string,
  ownerHostId: string,
  isOwnedByViewer: boolean,
): CloudChatSummary {
  return {
    identity: { taskId: "epic-1", chatId, ownerUserId },
    ownerHostId,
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
    isOwnedByViewer,
  };
}

function listedRows(): CloudChatSummary[] {
  return [
    ...[...testState.cloudKnownChatIds].map((chatId) =>
      cloudRow(chatId, "user-1", "host-A", true),
    ),
    ...[...testState.collaboratorChatHostById].map(([chatId, ownerHostId]) =>
      cloudRow(chatId, "collaborator-1", ownerHostId, false),
    ),
    ...testState.otherCloudRows,
  ];
}

function retainedData(): { chats: CloudChatSummary[] } | undefined {
  return testState.retainedCloudRows === null
    ? undefined
    : { chats: testState.retainedCloudRows };
}

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatList: (args: { readonly enabled: boolean }) => {
    const isEnabled = args.enabled;
    const isSuccess = isEnabled && testState.cloudListState === "success";
    const isError =
      isEnabled &&
      (testState.cloudListState === "error" ||
        testState.cloudListState === "unsupported");
    return {
      data: isSuccess ? { chats: listedRows() } : retainedData(),
      error: isError
        ? {
            code:
              testState.cloudListState === "unsupported"
                ? "E_HOST_UNSUPPORTED"
                : "E_HOST_UNAVAILABLE",
          }
        : null,
      isEnabled,
      isError,
      isSuccess,
      isPending: isEnabled && testState.cloudListState === "pending",
      isFetching: false,
      refetch: testState.refetchCloudChats,
    };
  },
}));

// tab-group-view imports ChatDeadTileBannerContainer straight from chat-tile,
// whose real module graph needs the chat session registry + host runtime this
// render-focused suite deliberately does not provide (the EpicNodeTile mock
// used to sever that edge). Stub just the banner container at the same seam.
vi.mock(
  "@/components/epic-canvas/renderers/chat-tile",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/epic-canvas/renderers/chat-tile")
      >();
    return {
      ChatDeadTileBannerContainer: (
        props: {
          readonly testId: string;
          readonly reason: string;
          readonly sourceOwnerUserId?: string;
        } & ComponentProps<typeof actual.ChatDeadTileBannerContainer>,
      ) =>
        canvasCloneWire !== null ? (
          <actual.ChatDeadTileBannerContainer {...props} />
        ) : (
          <div
            data-testid={props.testId}
            data-reason={props.reason}
            // Surfaced so the substitution arm's owner threading is assertable:
            // the banner must receive the owner the OPENING ROW resolved, not be
            // left to re-derive it from a second cloud lookup.
            data-source-owner={props.sourceOwnerUserId}
          />
        ),
      // Whether a sandbox's own line replaces it is the chat tile's suite's to
      // pin; here the substitution only has to mount it.
      SubstitutedCatchingUpBanner: (props: {
        readonly testId: string;
        readonly reason: string;
      }) => <div data-testid={props.testId} data-reason={props.reason} />,
    };
  },
);

vi.mock("@/components/epic-canvas/renderers/epic-node-tile", async () => {
  const React = await import("react");
  const { usePaneCloseAutoFocusGuard } =
    await import("@/components/epic-tabs/pane-visibility-context");
  const { PublishedChatTile } =
    await import("@/components/epic-canvas/renderers/published-chat-tile");
  function MockTile(props: {
    readonly id: string;
    readonly isActive: boolean;
  }) {
    const closeAutoFocusGuard = usePaneCloseAutoFocusGuard(undefined);
    React.useEffect(() => {
      testState.mounts.set(props.id, (testState.mounts.get(props.id) ?? 0) + 1);
      testState.closeAutoFocusGuards.set(props.id, closeAutoFocusGuard);
      return () => {
        testState.unmounts.set(
          props.id,
          (testState.unmounts.get(props.id) ?? 0) + 1,
        );
        testState.closeAutoFocusGuards.delete(props.id);
      };
    }, [closeAutoFocusGuard, props.id]);

    return (
      <div data-testid={`tile-${props.id}`} data-active={props.isActive}>
        <button
          type="button"
          {...paneActivationDeferProps}
          data-testid={`deferred-activation-${props.id}`}
          onClick={() => {
            testState.deferredClicks.set(
              props.id,
              (testState.deferredClicks.get(props.id) ?? 0) + 1,
            );
          }}
        >
          Deferred action
        </button>
        <button
          type="button"
          {...paneActivationDeferProps}
          data-testid={`deferred-removal-${props.id}`}
          onClick={(event) => {
            testState.deferredRemovalClicks.set(
              props.id,
              (testState.deferredRemovalClicks.get(props.id) ?? 0) + 1,
            );
            event.currentTarget.remove();
          }}
        >
          Deferred action that replaces itself
        </button>
        <button
          type="button"
          data-testid={`stopped-pointer-activation-${props.id}`}
          onPointerDown={(event) => event.stopPropagation()}
        >
          Stopped pointer action
        </button>
      </div>
    );
  }

  function MockEpicNodeTile(props: {
    readonly node: EpicCanvasTileRef;
    readonly epicId: string;
    readonly viewTabId: string;
    readonly tileId: string;
    readonly isActive: boolean;
  }): ReactNode {
    testState.renderedTileRefs.set(props.node.id, props.node);
    if (canvasPublishedRead !== null && props.node.type === "published-chat") {
      return (
        <TabHostContext value={props.node.hostId}>
          <PublishedChatTile {...props} node={props.node} />
        </TabHostContext>
      );
    }
    return <MockTile id={props.node.id} isActive={props.isActive} />;
  }

  return { EpicNodeTile: MockEpicNodeTile };
});

const SPEC: EpicCanvasTileRef = {
  id: "spec-1",
  instanceId: "inst-spec-1",
  type: "spec",
  name: "Spec",
  hostId: "host-A",
};

const CHAT: EpicArtifactRef = {
  id: "chat-1",
  instanceId: "inst-chat-1",
  type: "chat",
  name: "Chat",
  hostId: "host-A",
};

function createChatHandle(args: {
  readonly instanceId: string | null;
  readonly servingHostId: string;
  readonly scopeKey: string;
  readonly expectedOwnerUserId: string | null;
  readonly beforeCreateStream?: () => void;
}): {
  readonly handle: ChatSessionStoreHandle;
  readonly callbacks: ChatStreamCallbacks;
  readonly callbacksAt: (index: number) => ChatStreamCallbacks;
  readonly sent: ChatSubscribeClientFrame[];
  readonly rangeRequests: ChatLoadRangeRequest[];
  readonly streamCreations: () => number;
} {
  const { instanceId, servingHostId, scopeKey, expectedOwnerUserId } = args;
  const callbacksByStream: ChatStreamCallbacks[] = [];
  const sent: ChatSubscribeClientFrame[] = [];
  const rangeRequests: ChatLoadRangeRequest[] = [];
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: CHAT.hostId,
    servingHostId,
    readServingHostVersion: () =>
      testState.directoryEntries.get(servingHostId)?.version ?? null,
    epicId: "epic-1",
    chatId: CHAT.id,
    userId: "clicked-owner",
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    ...(servingHostId === POOL_HOST_ID
      ? { poolRead: { expectedOwnerUserId } }
      : {}),
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (_epicId, _chatId, nextCallbacks) => {
      args.beforeCreateStream?.();
      callbacksByStream.push(nextCallbacks);
      return {
        sendAction: (frame) => sent.push(frame),
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => false,
        requestTranscriptRange: (request) => {
          rangeRequests.push(request);
        },
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      };
    },
  });
  const registry = __getChatSessionRegistryForTests();
  registry.acquire(
    {
      epicId: "epic-1",
      chatId: CHAT.id,
      hostId: CHAT.hostId,
      scopeKey,
      ...(instanceId === null ? {} : { tileInstanceId: instanceId }),
    },
    () => handle,
  );
  onTestFinished(() => {
    registry.disposeForEpic("epic-1");
  });
  const callbacks = callbacksByStream.at(0);
  if (callbacks === undefined) {
    throw new Error("expected the chat store to open its stream factory");
  }
  return {
    handle,
    callbacks,
    callbacksAt: (index) => {
      const streamCallbacks = callbacksByStream.at(index);
      if (streamCallbacks === undefined) {
        throw new Error(`expected chat stream callback ${index}`);
      }
      return streamCallbacks;
    },
    sent,
    rangeRequests,
    streamCreations: () => callbacksByStream.length,
  };
}

function createIndexUnavailableChatHandle(
  instanceId: string | null,
  expectedOwnerUserId: string | null,
) {
  return createChatHandle({
    instanceId,
    servingHostId: POOL_HOST_ID,
    scopeKey: "clicked-owner:pool-chat",
    expectedOwnerUserId,
  });
}

type WindowedChatSnapshot = Parameters<
  ChatStreamCallbacks["onWindowedSnapshot"]
>[0];

function clickedOwnerPoolSnapshot(): WindowedChatSnapshot {
  const ownerUserId = "clicked-owner";
  const message: OpenMessage = {
    role: "user",
    messageId: "loaded-pool-message",
    sender: { type: "user", userId: ownerUserId },
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Loaded clicked-owner pool chat" }],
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
    epicId: "epic-1",
    chatId: CHAT.id,
    snapshot: {
      chat: {
        id: CHAT.id,
        parentId: null,
        userId: ownerUserId,
        hostId: CHAT.hostId,
        title: CHAT.name,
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
      indexRevision: null,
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

function ownerRetrySnapshot(
  sentFrame: Extract<ChatSubscribeClientFrame, { kind: "send" }>,
): WindowedChatSnapshot {
  const sentMessage: OpenMessage = {
    role: "user",
    messageId: sentFrame.messageId,
    sender: sentFrame.sender,
    message: {
      kind: "user",
      content: sentFrame.content,
      browserAnnotations: sentFrame.browserAnnotations,
    },
    timestamp: 2,
    sessionAnchor: null,
  };
  const initial = clickedOwnerPoolSnapshot();
  return {
    ...initial,
    snapshot: {
      ...initial.snapshot,
      transcriptEpoch: 2,
      rowCount: 2,
      tail: {
        ...initial.snapshot.tail,
        messages: [...initial.snapshot.tail.messages, sentMessage],
      },
    },
  };
}

function clickedOwnerPoolSkeleton(
  snapshot: WindowedChatSnapshot,
): Parameters<ChatStreamCallbacks["onSkeletonChunk"]>[0] {
  return {
    kind: "skeletonChunk",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: CHAT.id,
    chunk: {
      epoch: 1,
      fromOrdinal: 0,
      entries: [
        ...buildRowSkeleton(
          {
            messages: snapshot.snapshot.tail.messages,
            events: snapshot.snapshot.tail.events,
            activeTurnId: null,
            chatId: CHAT.id,
          },
          transcriptPreviewProjection,
          null,
        ),
      ],
      isFinal: true,
    },
  };
}

const TERMINAL: EpicCanvasTileRef = {
  id: "terminal-1",
  instanceId: "inst-terminal-1",
  type: "terminal",
  name: "Terminal",
  hostId: "host-A",
  titleSource: "default",
  cwd: "/repo",
};

function specTab(n: number): EpicCanvasTileRef {
  return {
    id: `spec-${n}`,
    instanceId: `inst-spec-${n}`,
    type: "spec",
    name: `Spec ${n}`,
    hostId: "host-A",
  };
}

function fileTab(n: number): EpicCanvasTileRef {
  return {
    id: `file-${n}`,
    instanceId: `inst-file-${n}`,
    type: "file",
    name: `File ${n}`,
    hostId: "host-A",
  };
}

function pane(
  tabs: ReadonlyArray<EpicCanvasTileRef>,
  activeTabId: string | null,
): TilePane {
  return {
    kind: "pane",
    id: "group-1",
    tabInstanceIds: tabs.map((tab) => tab.instanceId),
    activeTabId,
    previewTabId: null,
    activationHistory: activeTabId === null ? [] : [activeTabId],
  };
}

// TabGroupView resolves its tab payloads via `usePaneTabRefs(tabId, pane)`,
// which reads `canvasByTabId[tabId].tilesByInstanceId`. Seed that so the pane's
// instanceIds resolve to the given refs.
/** The tile an open by address placed, beside which a tile tagged with another owner arrives. */
const HELD_OPEN_TILE = "inst-held-open";

function seedCanvas(
  tabs: ReadonlyArray<EpicCanvasTileRef>,
  activeTabId: string | null,
): void {
  seedCanvasWithActivePane(tabs, activeTabId, "group-1");
}

interface CanvasSeed {
  readonly tabs: ReadonlyArray<EpicCanvasTileRef>;
  readonly activeTabId: string | null;
  readonly activePaneId: string;
}

/** The canvas the last seed wrote, so an expectation can be filed over it. */
let lastSeed: CanvasSeed | null = null;

const SEEDED_ADDRESS: ChatOpenAddress = {
  epicId: "epic-1",
  chatId: CHAT.id,
  hostId: CHAT.hostId,
};

function isAtSeededAddress(tab: EpicCanvasTileRef): boolean {
  return (
    tab.type === "chat" &&
    tab.id === SEEDED_ADDRESS.chatId &&
    tab.hostId === SEEDED_ADDRESS.hostId
  );
}

function ownerTagOf(tile: EpicCanvasTileRef | undefined): string | undefined {
  return tile?.type === "chat" ? tile.ownerUserId : undefined;
}

/** Whether `onCanvas` is already the tile `tab` restates, tag included. */
function sameTag(
  onCanvas: EpicCanvasTileRef | undefined,
  tab: EpicCanvasTileRef,
): boolean {
  return onCanvas !== undefined && ownerTagOf(onCanvas) === ownerTagOf(tab);
}

function writeCanvas(seed: CanvasSeed): void {
  const { tabs, activeTabId, activePaneId } = seed;
  useEpicCanvasStore.setState({
    tabsById: {
      [VIEW_TAB_ID]: { tabId: VIEW_TAB_ID, epicId: "epic-1", name: "Epic 1" },
    },
    canvasByTabId: {
      [VIEW_TAB_ID]: {
        activePaneId,
        root: pane(tabs, activeTabId),
        tilesByInstanceId: Object.fromEntries(
          tabs.map((tab) => [tab.instanceId, tab]),
        ),
        sizesByGroupId: {},
      },
    },
  });
}

function seedCanvasWithActivePane(
  tabs: ReadonlyArray<EpicCanvasTileRef>,
  activeTabId: string | null,
  activePaneId: string,
): void {
  const seed: CanvasSeed = { tabs, activeTabId, activePaneId };
  lastSeed = seed;
  const held = readChatOpenExpectation(SEEDED_ADDRESS);
  const onCanvas =
    useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]
      ?.tilesByInstanceId ?? {};
  // A tile already standing on the canvas as it is restated is not an arrival.
  const atAddress = tabs.filter(
    (tab) => isAtSeededAddress(tab) && !sameTag(onCanvas[tab.instanceId], tab),
  );
  if (held !== null && atAddress.length > 0) {
    // Tiles of a held address arrive as an open by reference places them,
    // under the entry's token; the full canvas then restates them unchanged.
    writeCanvas({
      ...seed,
      tabs: tabs.filter((tab) => !isAtSeededAddress(tab)),
      activeTabId: null,
    });
    const authority = chatPlacementAuthority({
      address: SEEDED_ADDRESS,
      token: held.token,
      ownerUserId: held.expected.ownerUserId,
      focusOnly: false,
      checkDestination: () => true,
    });
    for (const tile of atAddress) {
      useEpicCanvasStore
        .getState()
        .placeTileInTabFromSource(VIEW_TAB_ID, tile, "direct_ui", {
          preview: false,
          authority,
        });
    }
  }
  writeCanvas(seed);
}

/**
 * A second tile of the held address in its own pane slot of the seeded
 * canvas, as the canvas places it: the reducer mints its instance id, which the
 * returned ref carries. The first tile's body is not mounted to be its
 * evidence, so the authority here holds the token only.
 */
function placeSecondTileOfSeededAddress(
  tile: EpicCanvasTileRef,
): EpicCanvasTileRef {
  const held = readChatOpenExpectation(SEEDED_ADDRESS);
  const seed = lastSeed;
  if (held === null || seed === null) throw new Error("no open is held");
  const holdsToken = chatPlacementAuthority({
    address: SEEDED_ADDRESS,
    token: held.token,
    ownerUserId: held.expected.ownerUserId,
    focusOnly: false,
    checkDestination: () => true,
  });
  const { placement } = useEpicCanvasStore
    .getState()
    .placeTileInPaneFromSource(VIEW_TAB_ID, seed.activePaneId, tile, {
      mode: "background",
      index: null,
      source: "direct_ui",
      authority: { ...holdsToken, allows: holdsToken.isCurrent },
    });
  if (placement.kind !== "created") throw new Error("no tile was created");
  return { ...tile, instanceId: placement.instanceId };
}

/**
 * Files `expected` at the seeded address, over the canvas already seeded: the
 * tiles at the address leave for the filing and are placed back under its token.
 */
function fileOverSeededCanvas(
  expected: ChatOpenExpectation,
  askedText: string,
): void {
  const seed = lastSeed;
  if (seed !== null) {
    writeCanvas({
      ...seed,
      tabs: seed.tabs.filter((tab) => !isAtSeededAddress(tab)),
      activeTabId: null,
    });
  }
  installChatOpenExpectation(SEEDED_ADDRESS, expected, askedText);
  if (seed !== null) {
    seedCanvasWithActivePane(seed.tabs, seed.activeTabId, seed.activePaneId);
  }
}

// The chat tab's routing menu mounts a mutation hook, and the banner's host
// name a query, so every tree needs a client.
const routingMenuQueryClient = new QueryClient();

function groupView(
  tabs: ReadonlyArray<EpicCanvasTileRef>,
  activeTabId: string | null,
  paneVisible: boolean,
): ReactNode {
  return (
    <QueryClientProvider client={routingMenuQueryClient}>
      <TooltipProvider>
        <PaneVisibilityContext.Provider value={paneVisible}>
          <TabGroupView
            epicId="epic-1"
            tabId={VIEW_TAB_ID}
            pane={pane(tabs, activeTabId)}
          />
        </PaneVisibilityContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function LivePaneView(): ReactNode {
  const root = useEpicCanvasStore(
    (state) => state.canvasByTabId[VIEW_TAB_ID]?.root,
  );
  if (root?.kind !== "pane") return null;
  return <TabGroupView epicId="epic-1" tabId={VIEW_TAB_ID} pane={root} />;
}

/**
 * The session `warmEpic` opened for epic-1: the strip reads a tab's bot face
 * from its store, so the hosted views mount under a real one.
 */
function warmEpicHandle(): OpenEpicStoreHandle {
  const session = __getOpenEpicRegistryForTests().peek("epic-1");
  if (session === null) throw new Error("epic-1 is not warm");
  return session;
}

function expectChatTabRows(
  tabs: ReadonlyArray<EpicCanvasTileRef>,
  selectedInstanceId: string,
  liveThreadTitle: string | null,
): void {
  for (const tab of tabs) {
    const row = screen.getByTestId(`tab-item-${tab.instanceId}`);
    const selected = tab.instanceId === selectedInstanceId;
    expect(row.textContent).toContain(
      tab.instanceId === tabs[1].instanceId && liveThreadTitle !== null
        ? liveThreadTitle
        : tab.name,
    );
    expect(row.getAttribute("aria-selected")).toBe(selected ? "true" : "false");
    expect(row.getAttribute("tabindex")).toBe(selected ? "0" : "-1");
  }
}

function trackTabOwners(): Set<string> {
  const touched = new Set<string>();
  testState.touchedTabOwners = touched;
  return touched;
}

function dispatchTabKey(
  type: "keydown" | "keyup",
  init: KeyboardEventInit,
): void {
  window.dispatchEvent(
    new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }),
  );
}

function pressShortTabChord(
  code: string,
  key: string,
  expectedTabId: string,
): void {
  act(() => {
    dispatchTabKey("keydown", {
      code: "ControlLeft",
      key: "Control",
      ctrlKey: true,
    });
    dispatchTabKey("keydown", { code, key, ctrlKey: true });
    dispatchTabKey("keyup", { code, key, ctrlKey: true });
    dispatchTabKey("keyup", { code: "ControlLeft", key: "Control" });
  });
  expect(
    useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.root,
  ).toMatchObject({ kind: "pane", activeTabId: expectedTabId });
}

function pressHeldTabChord(
  code: string,
  key: string,
  expectedTabId: string,
): void {
  act(() => {
    dispatchTabKey("keydown", {
      code: "ControlLeft",
      key: "Control",
      ctrlKey: true,
    });
    vi.advanceTimersByTime(300);
  });
  expect(screen.getByTestId("canvas-tab-digit-1")).toBeTruthy();
  act(() => {
    dispatchTabKey("keydown", { code, key, ctrlKey: true });
    dispatchTabKey("keyup", { code, key, ctrlKey: true });
  });
  expect(
    useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.root,
  ).toMatchObject({ kind: "pane", activeTabId: expectedTabId });
  act(() => {
    dispatchTabKey("keyup", { code: "ControlLeft", key: "Control" });
  });
  expect(screen.queryByTestId("canvas-tab-digit-1")).toBeNull();
}

function seedHostedTopLevelTab(): void {
  useEpicCanvasStore.setState((state) => ({
    ...state,
    openTabOrder: [VIEW_TAB_ID],
  }));
  const ref: TabRef = { kind: "epic", id: VIEW_TAB_ID };
  useTabsStore.setState((state) => ({
    ...state,
    items: [{ kind: "tab" as const, id: `tab:${ref.kind}:${ref.id}`, ref }],
    activeItemId: `tab:${ref.kind}:${ref.id}`,
    stripOrder: [ref],
  }));
}

function hostedGroupView(
  renderRecordBody: () => ReactNode,
  onPointerDownCapture: (() => void) | undefined,
): ReactNode {
  return (
    <QueryClientProvider client={routingMenuQueryClient}>
      <EpicSessionContext.Provider value={warmEpicHandle()}>
        <TooltipProvider>
          <PaneVisibilityContext.Provider value>
            <div onPointerDownCapture={onPointerDownCapture}>
              <TabGroupView
                epicId="epic-1"
                tabId={VIEW_TAB_ID}
                pane={pane([CHAT], CHAT.instanceId)}
              />
              <StableTileSurfaceHost renderRecordBody={renderRecordBody} />
            </div>
          </PaneVisibilityContext.Provider>
        </TooltipProvider>
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );
}

/**
 * F2 residual: the four-way ownership shape the
 * original probe used, resampled on demand.
 */
interface OwnershipSnapshot {
  readonly deleted: boolean;
  readonly member: boolean;
  readonly inline: boolean;
  readonly hosted: boolean;
}

function ownershipSnapshot(instanceId: string): OwnershipSnapshot {
  return {
    deleted: isChatRemoteDeleted(instanceId),
    member: getTileSurfaceMembership().has(instanceId),
    inline:
      document.querySelector('[data-testid="deleted-node-body"]') !== null,
    hosted:
      document.querySelector(
        `[${HOSTED_TILE_INSTANCE_ID_ATTRIBUTE}="${instanceId}"]`,
      ) !== null,
  };
}

/**
 * F2 residual: a genuine sibling `useLayoutEffect`
 * (no deps array - it re-samples on EVERY commit that touches this tree)
 * captures the four-way ownership shape the original probe used.
 * Rendered as the LAST sibling after `TabGroupView` and
 * `StableTileSurfaceHost`, its layout effect only runs once React has
 * finished processing every earlier sibling's own layout effects for the
 * SAME commit - so it observes exactly what has settled by the end of the
 * layout phase, strictly before any passive effect (a `useEffect`-based
 * report, if the fix regresses) gets a chance to run.
 *
 * This reliably discriminates `deleted`/`member`/`inline` (all three are
 * driven by plain, synchronous function calls in the report's own reaction
 * chain - see `tab-group-view.tsx`'s doc comment on
 * `reportChatRemoteDeletionState`). `hosted` is NOT part of what this probe
 * can prove: `StableTileSurfaceHost` reacts to membership through
 * `useSyncExternalStore`, a SEPARATE component whose consequential
 * re-render is necessarily a LATER React commit than the one containing
 * `TabGroupView`'s own layout effect - still synchronous and still strictly
 * pre-paint (nothing yields to the browser in between), but after this
 * probe's own same-commit vantage point has already sampled. Three other
 * techniques were tried to also pin `hosted` at this exact vantage point and
 * rejected, each confirmed empirically rather than assumed: an `act()`-
 * wrapped `rerender()`, a raw non-act `setState` plus a `setTimeout`
 * macrotask tick, and `react-dom`'s `flushSync` ALL settle to the fully
 * "fixed" shape even under the reverted `useEffect` mutation - in this
 * environment none of them stop short of also draining the passive effect,
 * so none can tell "resolved without ever yielding to a paint" apart from
 * "resolved, but only after yielding once" (a stricter case of the
 * established React-19 act-environment lesson - see
 * `chat-timeline.test.tsx` - which this component's simpler, unvirtualized
 * effect chain leaves no natural gap for even the raw-non-act/macrotask
 * variant to exploit). `hosted` clearing is instead covered by the
 * post-flip `waitFor` below, which confirms real eventual settlement.
 */
function LayoutPhaseOwnershipProbe(props: {
  readonly instanceId: string;
  readonly onSnapshot: (snapshot: OwnershipSnapshot) => void;
}): ReactNode {
  useLayoutEffect(() => {
    props.onSnapshot(ownershipSnapshot(props.instanceId));
  });
  return null;
}

describe("<TabGroupView />", () => {
  afterEach(() => {
    cleanup();
    testState.mounts.clear();
    testState.unmounts.clear();
    testState.renderedTileRefs.clear();
    testState.deferredClicks.clear();
    testState.deferredRemovalClicks.clear();
    testState.closeAutoFocusGuards.clear();
    testState.missingArtifactIds.clear();
    testState.stableTileSurfaceHostEnabled = false;
    testState.permissionRole = "owner";
    testState.touchedTabOwners = null;
    testState.chatRenameRequests.length = 0;
    testState.captureChatRename = false;
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    usePaneEmphasisStore.setState({ outlinedInstanceId: null, flash: null });
    useFloatingVideoTilesStore.setState({ instanceIds: new Set() });
    useEpicDndStore.setState(useEpicDndStore.getInitialState(), true);
  });

  it("leaves an opening chat's body in reach while the task's session is establishing", () => {
    const opening: EpicCanvasTileRef = {
      type: "chat-opening",
      id: "opening-1",
      instanceId: "inst-opening-1",
      name: "New chat",
      hostId: UNKNOWN_HOST_PLACEHOLDER,
    };
    seedCanvas([opening], opening.instanceId);

    render(
      <EpicSessionPresentationContext
        value={{
          kind: "establishing",
          targetHostId: null,
          originalHostId: null,
          retry: () => undefined,
          openOnOriginalHost: () => undefined,
        }}
      >
        {groupView([opening], opening.instanceId, true)}
      </EpicSessionPresentationContext>,
    );

    expect(
      screen.getByTestId(`tile-${opening.id}`).closest("[inert]"),
    ).toBeNull();
  });

  it.each<[string, EpicCanvasTileRef, string]>([
    [
      "an opening chat's body is active",
      {
        type: "chat-opening",
        id: "opening-1",
        instanceId: "inst-opening-1",
        name: "New chat",
        hostId: UNKNOWN_HOST_PLACEHOLDER,
      },
      "true",
    ],
    ["a chat's body is not active", CHAT, "false"],
  ])("with no role yet, %s", (_name, tile, active) => {
    testState.permissionRole = null;
    seedCanvas([tile], tile.instanceId);

    render(groupView([tile], tile.instanceId, true));

    expect(screen.getByTestId(`tile-${tile.id}`).dataset.active).toBe(active);
  });

  it("keeps the real 22-chat pane strip current while selection changes only its two tab owners", () => {
    const tabs = Array.from({ length: 22 }, (_, index): EpicCanvasTileRef => ({
      ...CHAT,
      id: `chat-${index}`,
      instanceId: `chat-instance-${index}`,
      name: `Chat ${index}`,
    }));
    seedCanvas(tabs, tabs[0].instanceId);
    useEpicCanvasStore.setState((state) => {
      const canvas = state.canvasByTabId[VIEW_TAB_ID];
      if (canvas?.root?.kind !== "pane") return state;
      return {
        ...state,
        canvasByTabId: {
          ...state.canvasByTabId,
          [VIEW_TAB_ID]: {
            ...canvas,
            root: {
              ...canvas.root,
              role: "threads",
              previewTabId: tabs[1].instanceId,
            },
          },
        },
      };
    });
    seedHostedTopLevelTab();
    useEpicCanvasStore.getState().setActiveTab(VIEW_TAB_ID);
    const originalBindings = useKeybindingStore.getState().bindings;
    useKeybindingStore.setState({ bindings: getDefaultBindings() });
    const epicRef = { kind: "epic", id: VIEW_TAB_ID } as const;
    useTabsStore.getState().focusRef(epicRef);
    const keybindingRouter = buildProviderRouterSource(
      `/epics/epic-1/${VIEW_TAB_ID}`,
    );
    const originalScrollDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollIntoView",
    );
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });

    try {
      render(
        <KeybindingProvider router={keybindingRouter}>
          <QueryClientProvider client={routingMenuQueryClient}>
            <TooltipProvider>
              <PaneVisibilityContext.Provider value>
                <LivePaneView />
              </PaneVisibilityContext.Provider>
            </TooltipProvider>
          </QueryClientProvider>
        </KeybindingProvider>,
      );

      expectChatTabRows(tabs, tabs[0].instanceId, null);
      const first = screen.getByTestId(`tab-item-${tabs[0].instanceId}`);
      const second = screen.getByTestId(`tab-item-${tabs[1].instanceId}`);
      expect(second.getAttribute("data-preview")).toBe("true");
      expect(
        screen
          .getByTestId(`tab-close-${tabs[0].instanceId}`)
          .classList.contains("opacity-100"),
      ).toBe(true);
      expect(
        screen
          .getByTestId(`tab-close-${tabs[1].instanceId}`)
          .classList.contains("opacity-100"),
      ).toBe(false);
      expect(screen.getByTestId("tab-active-accent").parentElement).toBe(first);

      fireEvent.contextMenu(
        screen.getByTestId(`tab-item-${tabs[0].instanceId}`),
      );
      expect(
        screen.getByRole("menuitem", { name: "Close to the Right" }),
      ).toBeTruthy();
      const duringSelection = trackTabOwners();
      act(() => {
        useEpicCanvasStore
          .getState()
          .setActiveTileTab(VIEW_TAB_ID, "group-1", tabs[1].instanceId);
      });

      expect(
        screen.getByRole("menuitem", { name: "Close to the Right" }),
      ).toBeTruthy();
      expect(second.getAttribute("data-preview")).toBe("true");
      expect(screen.getByTestId("tab-active-accent").parentElement).toBe(
        screen.getByTestId(`tab-item-${tabs[1].instanceId}`),
      );
      expect(
        screen
          .getByTestId(`tab-close-${tabs[1].instanceId}`)
          .classList.contains("opacity-100"),
      ).toBe(true);
      expect(
        screen
          .getByTestId(`tab-close-${tabs[0].instanceId}`)
          .classList.contains("opacity-100"),
      ).toBe(false);
      expectChatTabRows(tabs, tabs[1].instanceId, null);
      expect
        .soft(duringSelection)
        .toEqual(new Set([tabs[0].instanceId, tabs[1].instanceId]));
      expect(scrollIntoView.mock.contexts).toContain(second);

      const selectedSecond = screen.getByTestId(
        `tab-item-${tabs[1].instanceId}`,
      );
      const duringPromotion = trackTabOwners();
      fireEvent.doubleClick(selectedSecond);
      expect(selectedSecond.getAttribute("data-preview")).toBe("false");
      expect.soft(duringPromotion).toEqual(new Set([tabs[1].instanceId]));

      const duringActivity = trackTabOwners();
      act(() => {
        __setAgentActivityStateForTests(
          {
            ["epic-1"]: {
              working: [tabs[10].id],
              turn: [tabs[10].id],
            },
          },
          "local",
          "connected",
        );
        useEpicCanvasStore
          .getState()
          .setActiveTileTab(VIEW_TAB_ID, "group-1", tabs[2].instanceId);
      });
      expect(
        screen.getByTestId(`chat-tab-state-activity-${tabs[10].id}`),
      ).toBeTruthy();
      expect
        .soft(duringActivity)
        .toEqual(new Set([tabs[1].instanceId, tabs[2].instanceId]));

      fireEvent.contextMenu(
        screen.getByTestId(`tab-item-${tabs[1].instanceId}`),
      );
      const editTitle = screen.getByRole("menuitem", { name: "Edit Title" });
      fireEvent.click(editTitle);
      const editor = screen.getByTestId(
        `tab-title-input-${tabs[1].instanceId}`,
      );
      expect(document.activeElement).toBe(editor);
      testState.permissionRole = "viewer";
      act(() => {
        useEpicCanvasStore
          .getState()
          .setActiveTileTab(VIEW_TAB_ID, "group-1", tabs[0].instanceId);
      });
      expect(screen.getByTestId(`tab-title-input-${tabs[1].instanceId}`)).toBe(
        editor,
      );
      expect(document.activeElement).toBe(editor);
      fireEvent.keyDown(editor, { key: "Escape", code: "Escape" });
      fireEvent.contextMenu(
        screen.getByTestId(`tab-item-${tabs[0].instanceId}`),
      );
      expect(
        screen.getByRole("menuitem", { name: "Close to the Right" }),
      ).toBeTruthy();
      expect(screen.queryByRole("menuitem", { name: "Edit Title" })).toBeNull();

      fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
      testState.permissionRole = "owner";
      act(() => {
        useEpicCanvasStore
          .getState()
          .setActiveTileTab(VIEW_TAB_ID, "group-1", tabs[1].instanceId);
      });
      const duringKeyboardSelection = trackTabOwners();
      const firstTab = screen.getByTestId(`tab-item-${tabs[0].instanceId}`);
      firstTab.focus();
      fireEvent.keyDown(firstTab, { key: "Enter", code: "Enter" });
      expect(document.activeElement).toBe(firstTab);
      expect(
        useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.root,
      ).toMatchObject({ kind: "pane", activeTabId: tabs[0].instanceId });
      expect
        .soft(duringKeyboardSelection)
        .toEqual(new Set([tabs[0].instanceId, tabs[1].instanceId]));

      let duringChord = trackTabOwners();
      pressShortTabChord("BracketRight", "]", tabs[1].instanceId);
      expect
        .soft(duringChord)
        .toEqual(new Set([tabs[0].instanceId, tabs[1].instanceId]));
      duringChord = trackTabOwners();
      pressShortTabChord("BracketLeft", "[", tabs[0].instanceId);
      expect
        .soft(duringChord)
        .toEqual(new Set([tabs[0].instanceId, tabs[1].instanceId]));

      vi.useFakeTimers();
      try {
        pressHeldTabChord("BracketLeft", "[", tabs[21].instanceId);
        pressHeldTabChord("BracketRight", "]", tabs[0].instanceId);
      } finally {
        vi.useRealTimers();
      }

      act(() => {
        const dnd = useEpicDndStore.getState();
        dnd.dropPreviewChanged({
          kind: "artifact-tab-strip",
          groupId: "group-1",
          index: 2,
        });
      });
      const dropIndicator = screen.getByTestId("tab-strip-drop-indicator");
      expect(
        dropIndicator.closest(`[data-testid="tab-item-${tabs[2].instanceId}"]`),
      ).toBe(screen.getByTestId(`tab-item-${tabs[2].instanceId}`));
      act(() => {
        useEpicDndStore.getState().dropPreviewChanged(null);
      });
      expect(screen.queryByTestId("tab-strip-drop-indicator")).toBeNull();

      fireEvent.click(screen.getByTestId(`tab-close-${tabs[0].instanceId}`));
      expect(screen.queryByTestId(`tab-item-${tabs[0].instanceId}`)).toBeNull();
      expect(
        screen
          .getByTestId(`tab-item-${tabs[21].instanceId}`)
          .getAttribute("aria-selected"),
      ).toBe("true");
      expect(scrollIntoView.mock.contexts.at(-1)).toBe(
        screen.getByTestId(`tab-item-${tabs[21].instanceId}`),
      );

      act(() => {
        useEpicCanvasStore.getState().moveTabOnTabStrip(VIEW_TAB_ID, {
          sourcePaneId: "group-1",
          tabId: tabs[21].instanceId,
          targetPaneId: "group-1",
          targetIndex: 0,
        });
      });
      act(() => {
        useEpicCanvasStore
          .getState()
          .setActiveTileTab(VIEW_TAB_ID, "group-1", tabs[20].instanceId);
      });
      scrollIntoView.mockClear();
      act(() => {
        useEpicCanvasStore
          .getState()
          .setActiveTileTab(VIEW_TAB_ID, "group-1", tabs[21].instanceId);
      });
      const reordered = screen.getByTestId(`tab-item-${tabs[21].instanceId}`);
      expect(scrollIntoView.mock.contexts).toContain(reordered);
      fireEvent.contextMenu(reordered);
      const closeRight = screen.getByRole("menuitem", {
        name: "Close to the Right",
      });
      fireEvent.click(closeRight);
      expect(screen.getAllByRole("tab")).toHaveLength(1);
      expect(
        screen
          .getByTestId(`tab-item-${tabs[21].instanceId}`)
          .getAttribute("aria-selected"),
      ).toBe("true");
      expect(scrollIntoView.mock.contexts.at(-1)).toBe(
        screen.getByTestId(`tab-item-${tabs[21].instanceId}`),
      );
    } finally {
      cleanup();
      useTabsStore.setState(useTabsStore.getInitialState(), true);
      useKeybindingStore.setState({ bindings: originalBindings });
      __resetTabNavigationControllerForTesting();
      __resetAgentActivityStoreForTests();
      if (originalScrollDescriptor === undefined) {
        Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
      } else {
        Object.defineProperty(
          HTMLElement.prototype,
          "scrollIntoView",
          originalScrollDescriptor,
        );
      }
    }
  });

  it("persists a live thread title without rendering siblings and passes the inactive thread and host to the rename mutation", async () => {
    const tabs = [
      {
        ...CHAT,
        id: "plain-chat",
        instanceId: "plain-instance",
        name: "Plain",
        hostId: "host-B",
      },
      {
        ...CHAT,
        id: "thread-chat",
        instanceId: "thread-instance",
        name: "Snapshot title",
      },
      {
        ...CHAT,
        id: "untouched-chat",
        instanceId: "untouched-instance",
        name: "Untouched",
      },
    ] satisfies ReadonlyArray<EpicCanvasTileRef>;
    warmEpic("epic-1", [
      chatProjection(tabs[1].id, {
        hostId: tabs[1].hostId,
        threadOf: "parent-chat",
        title: "Initial thread title",
      }),
    ]);
    const session = warmEpicHandle();
    seedCanvas(tabs, tabs[0].instanceId);
    seedHostedTopLevelTab();
    useEpicCanvasStore.getState().setActiveTab(VIEW_TAB_ID);
    testState.captureChatRename = true;

    let releaseRenameHold: (() => void) | null = null;
    let restoreBeginRename: (() => void) | null = null;
    try {
      releaseRenameHold = markRenameInFlight("epic-1", tabs[1].id);
      render(
        <EpicSessionContext.Provider value={session}>
          <QueryClientProvider client={routingMenuQueryClient}>
            <TooltipProvider>
              <PaneVisibilityContext.Provider value>
                <LivePaneView />
              </PaneVisibilityContext.Provider>
            </TooltipProvider>
          </QueryClientProvider>
        </EpicSessionContext.Provider>,
      );
      expect(
        screen.getByTestId(`tab-title-${tabs[1].instanceId}`).textContent,
      ).toContain("Initial thread title");

      const duringSwitch = trackTabOwners();
      act(() => {
        useEpicCanvasStore
          .getState()
          .setActiveTileTab(VIEW_TAB_ID, "group-1", tabs[1].instanceId);
      });
      expectChatTabRows(tabs, tabs[1].instanceId, "Initial thread title");
      expect
        .soft(duringSwitch)
        .toEqual(new Set([tabs[0].instanceId, tabs[1].instanceId]));

      const originalTabRef =
        useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]
          ?.tilesByInstanceId[tabs[1].instanceId];
      const duringRecord = trackTabOwners();
      act(() => {
        session.store.setState((state) => {
          const row = state.chats.byId[tabs[1].id];
          return {
            chats: {
              ...state.chats,
              byId: {
                ...state.chats.byId,
                [tabs[1].id]: { ...row, title: "Live record title" },
              },
            },
          };
        });
      });
      expect(
        screen.getByTestId(`tab-title-${tabs[1].instanceId}`).textContent,
      ).toContain("Live record title");
      const currentTabRef =
        useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]
          ?.tilesByInstanceId[tabs[1].instanceId];
      expect(currentTabRef).toBe(originalTabRef);
      expect(currentTabRef?.name).toBe("Snapshot title");
      expect.soft(duringRecord).toEqual(new Set([tabs[1].instanceId]));
      const afterRelease = trackTabOwners();
      act(() => releaseRenameHold?.());
      releaseRenameHold = null;
      expect(
        useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]
          ?.tilesByInstanceId[tabs[1].instanceId]?.name,
      ).toBe("Live record title");
      expect.soft(afterRelease).toEqual(new Set([tabs[1].instanceId]));

      act(() => {
        useEpicCanvasStore
          .getState()
          .setActiveTileTab(VIEW_TAB_ID, "group-1", tabs[0].instanceId);
      });
      expectChatTabRows(tabs, tabs[0].instanceId, "Live record title");

      fireEvent.contextMenu(
        screen.getByTestId(`tab-item-${tabs[1].instanceId}`),
      );
      fireEvent.click(screen.getByRole("menuitem", { name: "Edit Title" }));
      const editor = screen.getByTestId(
        `tab-title-input-${tabs[1].instanceId}`,
      );
      expect(document.activeElement).toBe(editor);
      fireEvent.change(editor, { target: { value: "Committed title" } });
      const actualBeginRename = session.store.getState().beginRenameMutation;
      const renameStamp: { current: Promise<string | null> | null } = {
        current: null,
      };
      const beginRenameSpy = vi
        .spyOn(session.store.getState(), "beginRenameMutation")
        .mockImplementation((nodeId, title) => {
          renameStamp.current = actualBeginRename(nodeId, title);
          return renameStamp.current;
        });
      restoreBeginRename = () => beginRenameSpy.mockRestore();
      expect(
        useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.root,
      ).toMatchObject({ kind: "pane", activeTabId: tabs[0].instanceId });
      act(() => {
        fireEvent.keyDown(editor, { key: "Enter", code: "Enter" });
      });
      expect(beginRenameSpy).toHaveBeenCalledTimes(1);
      const stamped = renameStamp.current;
      if (stamped === null) {
        throw new Error("expected a rename stamp promise");
      }
      await act(async () => {
        await stamped;
      });
      expect(testState.chatRenameRequests).toEqual([
        {
          epicId: "epic-1",
          chatId: tabs[1].id,
          title: "Committed title",
          hostId: tabs[1].hostId,
        },
      ]);
      fireEvent.contextMenu(
        screen.getByTestId(`tab-item-${tabs[1].instanceId}`),
      );
      fireEvent.click(screen.getByRole("menuitem", { name: "Close" }));
      expect(
        useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.root,
      ).toMatchObject({
        kind: "pane",
        tabInstanceIds: [tabs[0].instanceId, tabs[2].instanceId],
        activeTabId: tabs[0].instanceId,
      });
    } finally {
      if (releaseRenameHold !== null) act(() => releaseRenameHold?.());
      if (restoreBeginRename !== null) restoreBeginRename();
      cleanup();
      coolAllEpics();
      useTabsStore.setState(useTabsStore.getInitialState(), true);
    }
  });

  describe("whether a person opened a tile", () => {
    const FIRST = specTab(1);
    const SECOND = specTab(2);

    // Forget an opening an earlier case left behind.
    beforeEach(() => {
      notePersonTileOpening("reset");
      takePersonTileOpening("reset");
    });

    function shownTab(): string | null | undefined {
      const root =
        useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.root;
      return root?.kind === "pane" ? root.activeTabId : undefined;
    }

    it("notes the tab pressed in the strip", () => {
      seedCanvas([FIRST, SECOND], FIRST.instanceId);
      render(groupView([FIRST, SECOND], FIRST.instanceId, true));

      fireEvent.click(screen.getByTestId(`tab-item-${SECOND.instanceId}`));

      expect(shownTab()).toBe(SECOND.instanceId);
      expect(takePersonTileOpening(SECOND.instanceId)).toBe(true);
    });

    it("notes nothing when a press inside the page activates its pane", async () => {
      seedCanvasWithActivePane([SPEC], SPEC.instanceId, "other-group");
      render(groupView([SPEC], SPEC.instanceId, true));

      fireEvent.pointerDown(
        await screen.findByTestId(`stopped-pointer-activation-${SPEC.id}`),
      );

      expect(
        useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.activePaneId,
      ).toBe("group-1");
      expect(takePersonTileOpening(SPEC.instanceId)).toBe(false);
    });

    it("does not note the neighbour a closed tab leaves showing", () => {
      seedCanvas([FIRST, SECOND], SECOND.instanceId);
      render(groupView([FIRST, SECOND], SECOND.instanceId, true));

      fireEvent.click(screen.getByTestId(`tab-close-${SECOND.instanceId}`));

      expect(shownTab()).toBe(FIRST.instanceId);
      expect(takePersonTileOpening(FIRST.instanceId)).toBe(false);
    });
  });

  it("defers pane activation until after activation-safe child clicks run", async () => {
    const tabs = [SPEC];
    seedCanvasWithActivePane(tabs, SPEC.instanceId, "other-group");
    render(groupView(tabs, SPEC.instanceId, true));

    await waitFor(() => {
      expect(testState.mounts.get(SPEC.id)).toBe(1);
    });

    const deferredButton = screen.getByRole<HTMLButtonElement>("button", {
      name: "Deferred action",
    });

    fireEvent.pointerDown(deferredButton);

    expect(
      useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.activePaneId,
    ).toBe("other-group");

    fireEvent.click(deferredButton);

    expect(testState.deferredClicks.get(SPEC.id)).toBe(1);
    await waitFor(() => {
      expect(
        useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.activePaneId,
      ).toBe("group-1");
    });
  });

  it("activates a physical pane before a descendant stops pointerdown propagation", async () => {
    const tabs = [SPEC];
    seedCanvasWithActivePane(tabs, SPEC.instanceId, "other-group");
    render(groupView(tabs, SPEC.instanceId, true));

    const stoppedPointer = await screen.findByTestId(
      `stopped-pointer-activation-${SPEC.id}`,
    );
    fireEvent.pointerDown(stoppedPointer);

    expect(
      useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.activePaneId,
    ).toBe("group-1");
  });

  it("activates after a deferred child removes itself during its click action", async () => {
    const tabs = [SPEC];
    seedCanvasWithActivePane(tabs, SPEC.instanceId, "other-group");
    render(groupView(tabs, SPEC.instanceId, true));

    await waitFor(() => {
      expect(testState.mounts.get(SPEC.id)).toBe(1);
    });

    const deferredButton = screen.getByRole<HTMLButtonElement>("button", {
      name: "Deferred action that replaces itself",
    });

    fireEvent.pointerDown(deferredButton);
    expect(
      useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.activePaneId,
    ).toBe("other-group");

    fireEvent.click(deferredButton);

    expect(testState.deferredRemovalClicks.get(SPEC.id)).toBe(1);
    expect(deferredButton.isConnected).toBe(false);
    await waitFor(() => {
      expect(
        useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.activePaneId,
      ).toBe("group-1");
    });
  });

  it("gives keyboard focus ownership to the inactive inner pane", async () => {
    const tabs = [SPEC];
    seedCanvasWithActivePane(tabs, SPEC.instanceId, "other-group");
    render(groupView(tabs, SPEC.instanceId, true));

    const button = screen.getByRole<HTMLButtonElement>("button", {
      name: "Deferred action",
    });
    button.focus();

    await waitFor(() => {
      expect(
        useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.activePaneId,
      ).toBe("group-1");
    });
    expect(document.activeElement).toBe(button);
  });

  it("prevents close-autofocus from bouncing ownership to an inactive inner pane", async () => {
    const tabs = [SPEC];
    seedCanvas(tabs, SPEC.instanceId);
    const view = render(groupView(tabs, SPEC.instanceId, true));

    await waitFor(() => {
      expect(testState.closeAutoFocusGuards.get(SPEC.id)).toBeDefined();
    });
    seedCanvasWithActivePane(tabs, SPEC.instanceId, "other-group");
    view.rerender(groupView(tabs, SPEC.instanceId, true));
    await waitFor(() => {
      expect(view.getByTestId("tab-group").dataset.active).toBe("false");
    });

    const closeAutoFocusEvent = new Event("closeAutoFocus", {
      cancelable: true,
    });
    testState.closeAutoFocusGuards.get(SPEC.id)?.(closeAutoFocusEvent);

    expect(closeAutoFocusEvent.defaultPrevented).toBe(true);
  });

  it("keeps recently active tabs mounted under display:none and evicts past the LRU cap", async () => {
    const tabs = [specTab(1), specTab(2), specTab(3), specTab(4)];
    seedCanvas(tabs, "inst-spec-1");
    const { container, rerender } = render(
      groupView(tabs, "inst-spec-1", true),
    );

    await waitFor(() => {
      expect(testState.mounts.get("spec-1")).toBe(1);
    });

    seedCanvas(tabs, "inst-spec-2");
    rerender(groupView(tabs, "inst-spec-2", true));

    // Switching away keeps the previous tab mounted (no unmount), hidden
    // via display:none.
    expect(testState.unmounts.get("spec-1")).toBeUndefined();
    const hiddenLayer = container.querySelector(
      '[data-tab-instance-id="inst-spec-1"]',
    );
    expect(hiddenLayer?.getAttribute("data-selected")).toBe("false");
    expect(hiddenLayer?.classList.contains("hidden")).toBe(true);
    const selectedLayer = container.querySelector(
      '[data-tab-instance-id="inst-spec-2"]',
    );
    expect(selectedLayer?.classList.contains("hidden")).toBe(false);

    // Visiting two more tabs evicts the least recently active one.
    seedCanvas(tabs, "inst-spec-3");
    rerender(groupView(tabs, "inst-spec-3", true));
    seedCanvas(tabs, "inst-spec-4");
    rerender(groupView(tabs, "inst-spec-4", true));

    expect(testState.unmounts.get("spec-1")).toBe(1);
    expect(testState.unmounts.get("spec-2")).toBeUndefined();
    expect(testState.unmounts.get("spec-3")).toBeUndefined();

    // Switching back to a kept-alive tab is a visibility toggle, not a
    // remount; the evicted tab pays a fresh mount.
    seedCanvas(tabs, "inst-spec-3");
    rerender(groupView(tabs, "inst-spec-3", true));
    expect(testState.mounts.get("spec-3")).toBe(1);
    seedCanvas(tabs, "inst-spec-1");
    rerender(groupView(tabs, "inst-spec-1", true));
    expect(testState.mounts.get("spec-1")).toBe(2);
  });

  it("collapses a hidden pane to the active tab plus terminals", async () => {
    const tabs = [TERMINAL, specTab(1), specTab(2)];
    seedCanvas(tabs, "inst-spec-1");
    const { rerender } = render(groupView(tabs, "inst-spec-1", true));

    seedCanvas(tabs, "inst-spec-2");
    rerender(groupView(tabs, "inst-spec-2", true));
    await waitFor(() => {
      expect(testState.mounts.get("spec-1")).toBe(1);
    });
    expect(testState.unmounts.get("spec-1")).toBeUndefined();

    // The pane goes to the background: the LRU keep-alive unmounts, the
    // active tab and the pinned terminal survive.
    rerender(groupView(tabs, "inst-spec-2", false));
    expect(testState.unmounts.get("spec-1")).toBe(1);
    expect(testState.unmounts.get("spec-2")).toBeUndefined();
    expect(testState.unmounts.get("terminal-1")).toBeUndefined();
  });

  it("hides and shows a pane without drawing its tab strip or losing a kept body", () => {
    const tabs = [TERMINAL, CHAT, specTab(1), specTab(2)];
    seedCanvas(tabs, "inst-spec-2");
    const group = (
      <TabGroupView
        epicId="epic-1"
        tabId={VIEW_TAB_ID}
        pane={{
          ...pane(tabs, "inst-spec-2"),
          activationHistory: ["inst-spec-2", CHAT.instanceId],
        }}
      />
    );
    const shown = (paneVisible: boolean): ReactNode => (
      <QueryClientProvider client={routingMenuQueryClient}>
        <TooltipProvider>
          <PaneVisibilityContext.Provider value={paneVisible}>
            {group}
          </PaneVisibilityContext.Provider>
        </TooltipProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(shown(true));
    const kept = [TERMINAL.id, CHAT.id, "spec-2"];
    for (const id of kept) expect(testState.mounts.get(id)).toBe(1);
    const stripDraws = testState.stripDraws;
    expect(stripDraws).toBeGreaterThan(0);

    rerender(shown(false));
    rerender(shown(true));

    expect(testState.stripDraws).toBe(stripDraws);
    for (const id of kept) {
      expect(testState.mounts.get(id)).toBe(1);
      expect(testState.unmounts.get(id)).toBeUndefined();
    }
  });

  // A body that unmounts under a floating video leaves the detached video
  // playing in its window with nothing to stop it.
  it("keeps a floating file tile's body mounted in a hidden pane while it is not the active tab, until it stops floating", async () => {
    const tabs = [fileTab(1), specTab(1)];
    seedCanvas(tabs, "inst-file-1");
    const { rerender } = render(groupView(tabs, "inst-file-1", true));
    seedCanvas(tabs, "inst-spec-1");
    rerender(groupView(tabs, "inst-spec-1", true));
    await waitFor(() => {
      expect(testState.mounts.get("file-1")).toBe(1);
    });
    act(() => setTileVideoFloating("inst-file-1", true));

    rerender(groupView(tabs, "inst-spec-1", false));
    expect(testState.unmounts.get("file-1")).toBeUndefined();
    expect(testState.unmounts.get("spec-1")).toBeUndefined();

    act(() => setTileVideoFloating("inst-file-1", false));
    expect(testState.unmounts.get("file-1")).toBe(1);
    expect(testState.unmounts.get("spec-1")).toBeUndefined();
  });

  it("conceals inactive html tabs via visibility while keeping canvas tabs display:none", () => {
    const htmlTab: EpicCanvasTileRef = {
      id: "html-1",
      instanceId: "inst-html-1",
      type: "html",
      name: "Report",
      hostId: "host-A",
    };
    const canvasTab: EpicCanvasTileRef = {
      id: "canvas-1",
      instanceId: "inst-canvas-1",
      type: "canvas",
      name: "Board",
      hostId: "host-A",
    };
    const tabs: ReadonlyArray<EpicCanvasTileRef> = [htmlTab, canvasTab, CHAT];

    seedCanvas(tabs, htmlTab.instanceId);
    const { container, rerender } = render(
      groupView(tabs, htmlTab.instanceId, true),
    );
    seedCanvas(tabs, canvasTab.instanceId);
    rerender(groupView(tabs, canvasTab.instanceId, true));
    seedCanvas(tabs, CHAT.instanceId);
    rerender(groupView(tabs, CHAT.instanceId, true));

    const htmlLayer = container.querySelector(
      `[data-testid="pane-tab-layer"][data-tab-instance-id="${htmlTab.instanceId}"]`,
    );
    const canvasLayer = container.querySelector(
      `[data-testid="pane-tab-layer"][data-tab-instance-id="${canvasTab.instanceId}"]`,
    );

    expect(htmlLayer).not.toBeNull();
    expect(htmlLayer?.classList.contains("invisible")).toBe(true);
    expect(htmlLayer?.classList.contains("pointer-events-none")).toBe(true);
    expect(htmlLayer?.classList.contains("hidden")).toBe(false);

    expect(canvasLayer).not.toBeNull();
    expect(canvasLayer?.classList.contains("hidden")).toBe(true);
    expect(canvasLayer?.classList.contains("invisible")).toBe(false);
  });

  it("draws the strip's outline and flash on the pane whose visible tile they name, not on a tab behind it", async () => {
    const tabs = [specTab(1), specTab(2)];
    seedCanvas(tabs, "inst-spec-1");
    const { container } = render(groupView(tabs, "inst-spec-1", true));
    await waitFor(() => {
      expect(testState.mounts.get("spec-1")).toBe(1);
    });

    act(() => {
      outlinePaneOf("inst-spec-2");
      flashPaneOf("inst-spec-2");
    });
    expect(container.querySelector('[data-testid="pane-outline"]')).toBeNull();
    expect(container.querySelector('[data-testid="pane-flash"]')).toBeNull();

    act(() => {
      outlinePaneOf("inst-spec-1");
      flashPaneOf("inst-spec-1");
    });
    expect(
      container.querySelector('[data-testid="pane-outline"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-testid="pane-flash"]'),
    ).not.toBeNull();
  });

  it("falls back to the first tab when pane.activeTabId is null (resolveActivePaneTab wiring)", async () => {
    // Byte-equivalence pin: TabGroupView delegates
    // body active-tab resolution to `resolveActivePaneTab`. A null
    // activeTabId must still mount/select the first strip tab - same as the
    // previous inline fallback. Inactive never-visited tabs stay unmounted
    // under the keep-alive policy (not display:none).
    const tabs = [specTab(1), specTab(2)];
    seedCanvas(tabs, null);
    const { container } = render(groupView(tabs, null, true));

    await waitFor(() => {
      expect(testState.mounts.get("spec-1")).toBe(1);
    });
    const firstLayer = container.querySelector(
      '[data-tab-instance-id="inst-spec-1"]',
    );
    expect(firstLayer).not.toBeNull();
    expect(firstLayer?.getAttribute("data-selected")).toBe("true");
    expect(firstLayer?.classList.contains("hidden")).toBe(false);
    expect(
      container.querySelector('[data-tab-instance-id="inst-spec-2"]'),
    ).toBeNull();
    expect(testState.mounts.get("spec-2")).toBeUndefined();
  });

  it("falls back to the first tab when pane.activeTabId is stale (resolveActivePaneTab wiring)", async () => {
    const tabs = [specTab(1), specTab(2)];
    const staleActiveId = "inst-spec-gone";
    seedCanvas(tabs, staleActiveId);
    const { container } = render(groupView(tabs, staleActiveId, true));

    await waitFor(() => {
      expect(testState.mounts.get("spec-1")).toBe(1);
    });
    const firstLayer = container.querySelector(
      '[data-tab-instance-id="inst-spec-1"]',
    );
    expect(firstLayer).not.toBeNull();
    expect(firstLayer?.getAttribute("data-selected")).toBe("true");
    expect(firstLayer?.classList.contains("hidden")).toBe(false);
    expect(
      container.querySelector('[data-tab-instance-id="inst-spec-2"]'),
    ).toBeNull();
    expect(testState.mounts.get("spec-2")).toBeUndefined();
  });
});

/**
 * With the stable-tile-surface-host switch ON, ActiveTabBody
 * routes live chats through `TileSurfaceSlot` instead of the inline
 * EpicNodeTile body. The switch module is mocked with a live getter (see
 * `testState.stableTileSurfaceHostEnabled`) so these pins can flip it without
 * `vi.resetModules()` / re-importing TabGroupView.
 */
describe("<TabGroupView /> stable tile surface host routing (switch ON)", () => {
  beforeEach(() => {
    warmEpic("epic-1", []);
  });

  afterEach(() => {
    cleanup();
    coolAllEpics();
    testState.mounts.clear();
    testState.unmounts.clear();
    testState.deferredClicks.clear();
    testState.missingArtifactIds.clear();
    testState.unreachableHostIds.clear();
    testState.fatalCloseCodeByChatId.clear();
    testState.cloudKnownChatIds.clear();
    testState.collaboratorChatHostById.clear();
    testState.cloudListState = "success";
    testState.chatRecordListAuthoritative = true;
    testState.chatRetractionByChatId.clear();
    testState.sessionHostId = null;
    testState.projectedOwnerUserId = "user-1";
    testState.stableTileSurfaceHostEnabled = false;
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    tabCommandCoordinator.resetReconciliationForTesting();
    resetChatRemoteDeletionRegistryForTesting();
    resetTileSurfaceMembershipForTesting();
    resetTileSurfaceEnvironmentRegistryForTesting();
  });

  it("renders TileSurfaceSlot for a live chat instead of the inline EpicNodeTile body", async () => {
    testState.stableTileSurfaceHostEnabled = true;
    const tabs = [CHAT];
    seedCanvas(tabs, CHAT.instanceId);
    const { container } = render(groupView(tabs, CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector('[data-testid="tile-surface-slot"]'),
      ).not.toBeNull();
    });
    const slot = container.querySelector('[data-testid="tile-surface-slot"]');
    expect(slot?.getAttribute("data-tile-instance-id")).toBe(CHAT.instanceId);
    // Inline EpicNodeTile body must NOT mount for a hosted chat.
    expect(
      container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
    ).toBeNull();
    expect(testState.mounts.get(CHAT.id)).toBeUndefined();
  });

  it("keeps a remote-deleted chat on DeletedArtifactBody (not hosted) even with the switch ON", async () => {
    testState.stableTileSurfaceHostEnabled = true;
    testState.sessionHostId = CHAT.hostId;
    const tabs = [CHAT];
    testState.missingArtifactIds.add(CHAT.id);
    seedCanvas(tabs, CHAT.instanceId);
    const { container } = render(groupView(tabs, CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector('[data-testid="deleted-node-body"]'),
      ).not.toBeNull();
    });
    expect(
      container.querySelector('[data-testid="tile-surface-slot"]'),
    ).toBeNull();
    expect(
      container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
    ).toBeNull();
  });

  it("reports the remote-deletion transition into the shared registry so membership can react", async () => {
    testState.stableTileSurfaceHostEnabled = true;
    testState.sessionHostId = CHAT.hostId;
    const tabs = [CHAT];
    seedCanvas(tabs, CHAT.instanceId);
    const { container, rerender } = render(
      groupView(tabs, CHAT.instanceId, true),
    );

    await waitFor(() => {
      expect(
        container.querySelector('[data-testid="tile-surface-slot"]'),
      ).not.toBeNull();
    });
    expect(isChatRemoteDeleted(CHAT.instanceId)).toBe(false);

    // Same chat, still hosted going in - now becomes remote-deleted mid-session
    // (a Y.Doc sync event), not deleted from the start.
    testState.missingArtifactIds.add(CHAT.id);
    rerender(groupView(tabs, CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector('[data-testid="deleted-node-body"]'),
      ).not.toBeNull();
    });
    expect(
      container.querySelector('[data-testid="tile-surface-slot"]'),
    ).toBeNull();
    // `tile-surface-membership.ts`'s and `remote-deleted-chat-registry.ts`'s own
    // pure-function pins cover the membership-drop/registry-clear consequence
    // of this report (both are unreachable from this React-mounted harness:
    // `TileSurfaceSlot` never publishes here without a real epic session
    // handle, and no `StableTileSurfaceHost` sibling is mounted to observe).
    expect(isChatRemoteDeleted(CHAT.instanceId)).toBe(true);
  });

  it("design-review F2 residual: a real StableTileSurfaceHost sibling loses the hosted owner in the SAME pre-paint commit as the inline flip", async () => {
    testState.stableTileSurfaceHostEnabled = true;
    testState.sessionHostId = CHAT.hostId;
    const tabs = [CHAT];
    seedCanvas(tabs, CHAT.instanceId);
    // `seedCanvas` does not set `openTabOrder`; `getHeaderTabs()` (the
    // top-level retention layer's source of truth) resolves this view tab
    // only through `openTabOrder`, not `tabsById` alone.
    useEpicCanvasStore.setState((state) => ({
      ...state,
      openTabOrder: [VIEW_TAB_ID],
    }));
    const ref: TabRef = { kind: "epic", id: VIEW_TAB_ID };
    useTabsStore.setState((state) => ({
      ...state,
      items: [{ kind: "tab" as const, id: `tab:${ref.kind}:${ref.id}`, ref }],
      activeItemId: `tab:${ref.kind}:${ref.id}`,
      stripOrder: [ref],
    }));
    resetTileSurfaceEnvironmentRegistryForTesting();

    const snapshots: OwnershipSnapshot[] = [];
    const tree = (): ReactNode => (
      <QueryClientProvider client={routingMenuQueryClient}>
        <TooltipProvider>
          <PaneVisibilityContext.Provider value>
            <TabGroupView
              epicId="epic-1"
              tabId={VIEW_TAB_ID}
              pane={pane(tabs, CHAT.instanceId)}
            />
            <StableTileSurfaceHost
              renderRecordBody={() => <div data-testid="hosted-body-stub" />}
            />
            <LayoutPhaseOwnershipProbe
              instanceId={CHAT.instanceId}
              onSnapshot={(snapshot) => snapshots.push(snapshot)}
            />
          </PaneVisibilityContext.Provider>
        </TooltipProvider>
      </QueryClientProvider>
    );

    const { rerender } = render(tree());
    await waitFor(() => {
      expect(getTileSurfaceMembership().has(CHAT.instanceId)).toBe(true);
    });

    // A real published environment - not a manufactured DOM node - so a real
    // `StableTileSurfaceHost` record is genuinely mounted before the flip.
    // `publishTileSurfaceEnvironment` synchronously notifies its
    // `useSyncExternalStore` subscribers outside any RTL-driven update, so
    // wrap it the same way the transfer-gap test wraps its store mutation.
    act(() => {
      publishTileSurfaceEnvironment(
        buildSyntheticTileSurfaceEnvironment(CHAT.instanceId, {
          placement: {
            epicId: "epic-1",
            viewTabId: VIEW_TAB_ID,
            paneId: "group-1",
            hostId: "host-A",
          },
        }),
      );
    });
    await waitFor(() => {
      expect(
        document.querySelector('[data-testid="hosted-body-stub"]'),
      ).not.toBeNull();
    });

    // Discard every snapshot the setup steps above produced - only the
    // deletion-triggering commit's samples matter.
    snapshots.length = 0;

    testState.missingArtifactIds.add(CHAT.id);
    rerender(tree());

    await waitFor(() => {
      // Confirms real eventual settlement - including `StableTileSurfaceHost`
      // actually dropping the stale record - so a genuinely broken
      // transition doesn't silently pass this test. See
      // `LayoutPhaseOwnershipProbe`'s doc comment for why `hosted`'s exact
      // pre-paint timing isn't independently provable in this environment,
      // even though it's provably synchronous by construction (a plain,
      // uninterrupted `useSyncExternalStore` cascade from the same report).
      expect(isChatRemoteDeleted(CHAT.instanceId)).toBe(true);
      expect(
        document.querySelector(
          `[${HOSTED_TILE_INSTANCE_ID_ATTRIBUTE}="${CHAT.instanceId}"]`,
        ),
      ).toBeNull();
    });

    expect(snapshots.length).toBeGreaterThan(0);
    // The FIRST post-trigger commit's layout-phase snapshot is the one that
    // discriminates the report's own effect type: `LayoutPhaseOwnershipProbe`
    // is the LAST sibling, so by the time ITS layout effect runs,
    // `TabGroupView`'s own layout effect (and the synchronous registry/
    // membership chain it calls directly) has already completed for that
    // same commit - a passive-effect report would not have run yet at this
    // point, reproducing the exact `{ deleted: false, member:
    // true, inline: true, hosted: true }` red shape under the useEffect
    // mutation below.
    expect(snapshots[0].deleted).toBe(true);
    expect(snapshots[0].member).toBe(false);
    expect(snapshots[0].inline).toBe(true);
  });

  it("keeps a non-chat tile inline even with the switch ON", async () => {
    testState.stableTileSurfaceHostEnabled = true;
    const tabs = [SPEC];
    seedCanvas(tabs, SPEC.instanceId);
    const { container } = render(groupView(tabs, SPEC.instanceId, true));

    await waitFor(() => {
      expect(testState.mounts.get(SPEC.id)).toBe(1);
    });
    expect(
      container.querySelector(`[data-testid="tile-${SPEC.id}"]`),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-testid="tile-surface-slot"]'),
    ).toBeNull();
  });

  it("design-review F3: completes a deferred hosted activation on a real pointerdown+click on the hosted record itself", async () => {
    testState.stableTileSurfaceHostEnabled = true;
    const tabs = [CHAT];
    // Pane is not the active canvas pane - activation should flip activePaneId.
    seedCanvasWithActivePane(tabs, CHAT.instanceId, "other-group");
    seedHostedTopLevelTab();
    render(
      hostedGroupView(
        () => (
          <button
            type="button"
            {...paneActivationDeferProps}
            data-testid="hosted-deferred-activation"
          >
            Deferred hosted action
          </button>
        ),
        undefined,
      ),
    );
    const hostedDeferred = await screen.findByTestId(
      "hosted-deferred-activation",
    );

    expect(
      useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.activePaneId,
    ).toBe("other-group");

    // A real pointerdown directly on the hosted deferred marker - no
    // physical-pane pointerdown involved - arms the deferred flag; the
    // subsequent click on the same hosted element completes it.
    fireEvent.pointerDown(hostedDeferred);
    expect(
      useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.activePaneId,
    ).toBe("other-group");
    fireEvent.click(hostedDeferred);

    await waitFor(() => {
      expect(
        useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.activePaneId,
      ).toBe("group-1");
    });
  });

  it("design-review F3: activates the pane immediately on a non-deferred pointerdown on a hosted record", async () => {
    testState.stableTileSurfaceHostEnabled = true;
    const tabs = [CHAT];
    seedCanvasWithActivePane(tabs, CHAT.instanceId, "other-group");
    seedHostedTopLevelTab();
    render(
      hostedGroupView(
        () => <div data-testid="hosted-non-deferred-body" />,
        undefined,
      ),
    );
    const hostedBody = await screen.findByTestId("hosted-non-deferred-body");

    // No `data-pane-activation-defer` anywhere on this target - ordinary
    // hosted clicks must activate on pointerdown itself, same as an ordinary
    // physical-pane pointerdown does via `handlePointerDownCapture`.
    fireEvent.pointerDown(hostedBody);

    expect(
      useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.activePaneId,
    ).toBe("group-1");
  });

  it("activates a hosted pane before a descendant stops pointerdown propagation", async () => {
    testState.stableTileSurfaceHostEnabled = true;
    seedCanvasWithActivePane([CHAT], CHAT.instanceId, "other-group");
    seedHostedTopLevelTab();
    render(
      hostedGroupView(
        () => (
          <button
            type="button"
            data-testid="hosted-stopped-pointer"
            onPointerDown={(event) => event.stopPropagation()}
          >
            Hosted stopped pointer action
          </button>
        ),
        undefined,
      ),
    );

    fireEvent.pointerDown(await screen.findByTestId("hosted-stopped-pointer"));

    expect(
      useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.activePaneId,
    ).toBe("group-1");
  });

  it("does not let descendant pointerdown preventDefault suppress a hosted claim", async () => {
    testState.stableTileSurfaceHostEnabled = true;
    seedCanvasWithActivePane([CHAT], CHAT.instanceId, "other-group");
    seedHostedTopLevelTab();
    render(
      hostedGroupView(
        () => (
          <button
            type="button"
            data-testid="hosted-prevented-pointer"
            onPointerDown={(event) => event.preventDefault()}
          >
            Hosted prevented pointer action
          </button>
        ),
        undefined,
      ),
    );

    fireEvent.pointerDown(
      await screen.findByTestId("hosted-prevented-pointer"),
    );

    expect(
      useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.activePaneId,
    ).toBe("group-1");
  });

  it("keeps the hosted claim structurally after document capture and before descendants across a full remount", async () => {
    testState.stableTileSurfaceHostEnabled = true;
    const order: string[] = [];
    const unsubscribe = useEpicCanvasStore.subscribe((next, previous) => {
      const nextPaneId = next.canvasByTabId[VIEW_TAB_ID]?.activePaneId ?? null;
      const previousPaneId =
        previous.canvasByTabId[VIEW_TAB_ID]?.activePaneId ?? null;
      if (nextPaneId === "group-1" && previousPaneId !== "group-1") {
        order.push("claim");
      }
    });
    onTestFinished(unsubscribe);
    // This wrapper is structurally below document but above the hosted plane.
    // Seeing it before the claim, and the target after the claim, proves the
    // document marker has completed before the plane dispatches ownership.
    const renderOrderingHarness = () =>
      hostedGroupView(
        () => (
          <div
            data-testid="hosted-ordering-target"
            onPointerDownCapture={() => order.push("descendant")}
          />
        ),
        () => order.push("plane-ancestor"),
      );

    seedCanvasWithActivePane([CHAT], CHAT.instanceId, "other-group");
    seedHostedTopLevelTab();
    let rendered = render(renderOrderingHarness());
    fireEvent.pointerDown(await screen.findByTestId("hosted-ordering-target"));
    expect(order).toEqual(["plane-ancestor", "claim", "descendant"]);

    rendered.unmount();
    seedCanvasWithActivePane([CHAT], CHAT.instanceId, "other-group");
    seedHostedTopLevelTab();
    order.length = 0;
    rendered = render(renderOrderingHarness());
    fireEvent.pointerDown(await screen.findByTestId("hosted-ordering-target"));
    expect(order).toEqual(["plane-ancestor", "claim", "descendant"]);
    rendered.unmount();
  });

  it("publishes the hosted control's pane activation focus intent through the real slot", async () => {
    testState.stableTileSurfaceHostEnabled = true;
    const tabs = [CHAT];
    seedCanvasWithActivePane(tabs, CHAT.instanceId, "other-group");
    seedHostedTopLevelTab();
    resetTileSurfaceEnvironmentRegistryForTesting();
    render(
      hostedGroupView(
        () => <button type="button">Hosted action</button>,
        undefined,
      ),
    );

    const hostedControl = await screen.findByRole("button", {
      name: "Hosted action",
    });
    expect(
      getTileSurfaceEnvironment(
        CHAT.instanceId,
      )?.paneActivation.focusIntent.shouldYieldAutoFocus(),
    ).toBe(false);

    fireEvent.pointerDown(hostedControl);

    expect(
      useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.activePaneId,
    ).toBe("group-1");
    expect(
      getTileSurfaceEnvironment(
        CHAT.instanceId,
      )?.paneActivation.focusIntent.shouldYieldAutoFocus(),
    ).toBe(true);
  });

  it("does not activate this pane when a hosted pointerdown belongs to a different paneId", async () => {
    testState.stableTileSurfaceHostEnabled = true;
    const tabs = [CHAT];
    seedCanvasWithActivePane(tabs, CHAT.instanceId, "other-group");
    const { container } = render(groupView(tabs, CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector('[data-testid="tile-surface-slot"]'),
      ).not.toBeNull();
    });

    const foreignHosted = document.createElement("div");
    foreignHosted.setAttribute(
      HOSTED_TILE_INSTANCE_ID_ATTRIBUTE,
      "inst-other-chat",
    );
    foreignHosted.setAttribute(HOSTED_TILE_PANE_ID_ATTRIBUTE, "sibling-pane");
    foreignHosted.setAttribute(
      HOSTED_TILE_VIEW_TAB_ID_ATTRIBUTE,
      "other-view-tab",
    );
    document.body.appendChild(foreignHosted);
    onTestFinished(() => foreignHosted.remove());
    const foreignBody = document.createElement("div");
    foreignBody.setAttribute("data-testid", "foreign-hosted-body");
    foreignHosted.appendChild(foreignBody);

    fireEvent.pointerDown(foreignBody);

    expect(
      useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.activePaneId,
    ).toBe("other-group");
  });
});

describe("<TabGroupView /> published-copy fallback for an unreachable bound host", () => {
  afterEach(() => {
    cleanup();
    testState.mounts.clear();
    testState.unmounts.clear();
    testState.missingArtifactIds.clear();
    testState.unreachableHostIds.clear();
    testState.fatalCloseCodeByChatId.clear();
    testState.cloudKnownChatIds.clear();
    testState.collaboratorChatHostById.clear();
    testState.cloudListState = "success";
    testState.chatRecordListAuthoritative = true;
    testState.chatRetractionByChatId.clear();
    testState.sessionHostId = null;
    testState.stableTileSurfaceHostEnabled = false;
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    tabCommandCoordinator.resetReconciliationForTesting();
    resetChatRemoteDeletionRegistryForTesting();
    resetTileSurfaceMembershipForTesting();
    resetTileSurfaceEnvironmentRegistryForTesting();
  });

  const PUBLISHED_COPY_TILE_ID = "published-chat:epic-1:user-1:chat-1";

  function setCloneCloudVerdict(authorized: boolean) {
    const profile = { userId: "user-1", userName: "U", email: "u@example.com" };
    const metadata = { userId: "user-1", username: "U" };
    const auth = useAuthStore.getState();
    if (authorized) auth.setSignedIn(profile, metadata, []);
    else auth.setUnverifiedSession(profile, metadata);
  }

  function createCloneTransport() {
    const transport = createQueuedEpicRequesterForIdentity({
      hostId: "destination-host",
      userId: "user-1",
      retryPolicy: null,
    });
    onTestFinished(() => {
      for (const socket of transport.sockets()) socket.drop();
      transport.releaseIdle();
    });
    return transport;
  }

  function renderCloneBanner(input: {
    readonly taskHostId: string;
    readonly listedTaskId: string;
    readonly headOnly: boolean;
    readonly omitPublishedTitle?: boolean;
  }) {
    const target = listedCloneComputer("destination-host", "user-1");
    const previous = boundAccountPreferences();
    canvasCloneWire = { ...target, hostId: "destination-host" };
    onTestFinished(() => {
      canvasCloneWire = null;
      canvasPublishedRead = null;
      testState.sessionHostClient = null;
      testState.retainedCloudRows = null;
      testState.otherCloudRows.length = 0;
      testState.tileSessionAddresses.delete(CHAT.instanceId);
      testState.ownerPoolState = null;
      target.spine.dispose();
      bindAccountPreferences(previous);
    });
    setCloneCloudVerdict(true);
    bindAccountPreferences({ accountId: "user-1", legacyEmail: null });
    useComposerRunSettingsStore.getState().setGlobalRunSettings(
      "destination-host",
      {
        harnessId: "traycer",
        model: "target-model",
        permissionMode: "supervised",
        profileId: null,
        profileBinding: undefined,
        reasoningEffort: null,
        serviceTier: null,
        agentMode: "regular",
        ultracode: false,
      },
      Date.now(),
    );
    const listed = {
      ...cloudRow(CHAT.id, "user-1", CHAT.hostId, true),
      identity: {
        taskId: input.listedTaskId,
        chatId: CHAT.id,
        ownerUserId: "user-1",
      },
      runSettingsSummary: "traycer",
      title: input.omitPublishedTitle === true ? null : "Published team title",
    };
    if (input.headOnly) {
      canvasPublishedRead = {
        kind: "refused",
        read: {
          chat: listed,
          outcome: {
            kind: "corrupt",
            reason: "part-missing",
            message: "The transcript part is missing.",
            diagnostic: "missing test part",
          },
        },
      };
    } else {
      testState.retainedCloudRows = [listed];
      testState.otherCloudRows.push(listed);
    }
    testState.missingArtifactIds.add(CHAT.id);
    testState.tileSessionAddresses.set(CHAT.instanceId, CHAT.id);
    testState.ownerPoolState = "ready";
    testState.fatalCloseCodeByChatId.set(CHAT.id, "CHAT_NOT_VISIBLE");
    testState.sessionHostId = input.taskHostId;
    testState.sessionHostClient = target.requester;
    const openedChat = { ...CHAT, ownerUserId: "user-1" };
    seedCanvas([openedChat], CHAT.instanceId);
    render(groupView([openedChat], CHAT.instanceId, true));
    return target;
  }

  it.each([
    ["same-host retained list", CHAT.hostId, "epic-1", false],
    ["cross-host retained list", "host-B", "epic-1", false],
    [
      "cross-host retained list for a different task",
      "host-B",
      "other-epic",
      false,
    ],
    ["matching published head only", "host-B", "epic-1", true],
    ["published head for a different task", "host-B", "other-epic", true],
  ] as const)(
    "clones through the substituted banner with %s",
    async (_scenario, taskHostId, listedTaskId, headOnly) => {
      const target = renderCloneBanner({ taskHostId, listedTaskId, headOnly });
      fireEvent.click(await screen.findByRole("button", { name: "Clone" }));
      await target.retried;
      expect(target.requests).toHaveLength(2);
      expect(target.requests[0].settings).toBeNull();
      if (listedTaskId === "epic-1") {
        expect(target.requests[1].settings).toMatchObject({
          harnessId: "traycer",
          model: "target-model",
        });
        expect(target.requests[1].title).toContain("Published team title");
      } else {
        expect(target.requests[1].settings).toBeNull();
        expect(target.requests[1].title).not.toContain("Published team title");
      }
    },
  );

  it.each([false, true])(
    "drops a cloud-only listing withdrawn while the target catalog is held, with reauthorization %s",
    async (reauthorized) => {
      const target = renderCloneBanner({
        taskHostId: "host-B",
        listedTaskId: "epic-1",
        headOnly: true,
      });
      const catalog = target.holdCatalog();
      onTestFinished(catalog.release);
      fireEvent.click(await screen.findByRole("button", { name: "Clone" }));
      await catalog.asked;
      expect(target.requests).toHaveLength(1);
      act(() => {
        setCloneCloudVerdict(false);
        if (reauthorized) setCloneCloudVerdict(true);
      });
      catalog.release();
      await target.retried;

      expect(target.requests).toHaveLength(2);
      expect(target.requests[0].forkSource?.sourceOwnerUserId).toBe("user-1");
      expect(target.requests[1]).toMatchObject({ settings: null, title: "" });
    },
  );

  it.each(["queued", "committed", "closed"] as const)(
    "fences a cloud listing when the settings-only create is %s",
    async (phase) => {
      resetNegotiatedManifests();
      onTestFinished(resetNegotiatedManifests);
      const target = renderCloneBanner({
        taskHostId: "host-B",
        listedTaskId: "epic-1",
        headOnly: true,
      });
      const queued = createCloneTransport();
      target.useRetryTransport(queued.messenger);
      const clone = await screen.findByRole("button", { name: "Clone" });
      fireEvent.click(clone);
      const first = await queued.nextRequest("epic.createChat");
      const firstOutcome = first.completion.catch((error: unknown) => error);
      const socket = await queued.nextSocket();
      await writeOpen(socket);
      expect(
        socket.sentFrames.filter((frame) => frame.kind === "request"),
      ).toEqual([]);
      if (phase === "closed") {
        cleanup();
        socket.fireMessage(acceptedCreateOpenAck());
        const unsent = await firstOutcome;
        expect(unsent).toBeInstanceOf(HostRequestAbortedError);
        expect(mayHaveReachedHost(unsent)).toBe(false);
        expect(
          socket.sentFrames.filter((frame) => frame.kind === "request"),
        ).toEqual([]);
        expect(queued.requestCompletions()).toHaveLength(1);
        return;
      }
      const written = socket.nextSend();
      if (phase === "queued") act(() => setCloneCloudVerdict(false));
      socket.fireMessage(acceptedCreateOpenAck());
      const frame = await written;
      if (frame.kind !== "request")
        throw new Error("expected a settings-only create frame");
      expect(frame.method).toBe("epic.createChat");
      const { hostId, chatId, settings, title, forkSource } =
        createChatRequestSchemaV16.parse(frame.params);
      expect(hostId).toBe("destination-host");
      expect(forkSource ?? null).toBeNull();

      if (phase === "queued") {
        expect(settings).toBeNull();
        expect(title).toBe("");
        const unsent = await firstOutcome;
        expect(unsent).toBeInstanceOf(HostRequestAbortedError);
        expect(mayHaveReachedHost(unsent)).toBe(false);
        const firstRequest = createChatRequestSchemaV16.parse(first.params);
        expect(firstRequest.chatId).toBe(chatId);
        expect(firstRequest.settings?.harnessId).toBe("traycer");
        socket.fireMessage({
          kind: "response",
          requestId: frame.requestId,
          method: frame.method,
          schemaVersion: frame.schemaVersion,
          result: { chatId },
          error: null,
        });
      } else {
        expect(settings?.harnessId).toBe("traycer");
        expect(title).toContain("Published team title");
        act(() => setCloneCloudVerdict(false));
        socket.drop();
        expect(mayHaveReachedHost(await firstOutcome)).toBe(true);
      }

      await waitFor(() => expect(clone).toHaveProperty("disabled", false));
      expect(
        queued
          .sockets()
          .flatMap((item) => item.sentFrames)
          .filter((sent) => sent.kind === "request"),
      ).toEqual([frame]);
      expect(queued.requestCompletions()).toHaveLength(
        phase === "queued" ? 2 : 1,
      );
      expect(target.requests).toHaveLength(1);
    },
  );

  it.each([
    "initial",
    "initial without a published title",
    "replacement",
  ] as const)(
    "blocks the %s stripped create when the source closes before dispatch",
    async (phase) => {
      resetNegotiatedManifests();
      onTestFinished(resetNegotiatedManifests);
      const target = renderCloneBanner({
        taskHostId: "host-B",
        listedTaskId: "epic-1",
        headOnly: true,
        omitPublishedTitle: phase === "initial without a published title",
      });
      const stripped = createCloneTransport();
      const original = phase === "replacement" ? createCloneTransport() : null;
      const catalog = original === null ? target.holdCatalog() : null;
      target.useRetryTransport(original?.messenger ?? stripped.messenger);
      fireEvent.click(await screen.findByRole("button", { name: "Clone" }));

      if (catalog !== null) {
        await catalog.asked;
        act(() => setCloneCloudVerdict(false));
        catalog.release();
      }
      let originalChatId: string | null = null;
      if (original !== null) {
        const attempt = await original.nextRequest("epic.createChat");
        const result = attempt.completion.catch((error: unknown) => error);
        const socket = await original.nextSocket();
        await writeOpen(socket);
        originalChatId = createChatRequestSchemaV16.parse(
          attempt.params,
        ).chatId;
        target.useRetryTransport(stripped.messenger);
        act(() => setCloneCloudVerdict(false));
        socket.fireMessage(acceptedCreateOpenAck());
        const unsent = await result;
        expect(unsent).toBeInstanceOf(HostRequestAbortedError);
        expect(mayHaveReachedHost(unsent)).toBe(false);
        expect(socket.sentFrames.map((frame) => frame.kind)).toEqual(["open"]);
      }

      const attempt = await stripped.nextRequest("epic.createChat");
      const request = createChatRequestSchemaV16.parse(attempt.params);
      expect(request.settings).toBeNull();
      expect(request.title).toBe("");
      if (originalChatId !== null) expect(request.chatId).toBe(originalChatId);
      const socket = await stripped.nextSocket();
      await writeOpen(socket);
      const outcome = Promise.race([
        attempt.completion.catch((error: unknown) => error),
        socket.nextSend(),
      ]);
      cleanup();
      socket.fireMessage(acceptedCreateOpenAck());
      const unsent = await outcome;

      expect(unsent).toBeInstanceOf(HostRequestAbortedError);
      expect(mayHaveReachedHost(unsent)).toBe(false);
      expect(socket.sentFrames.map((frame) => frame.kind)).toEqual(["open"]);
      expect(stripped.requestCompletions()).toHaveLength(1);
    },
  );

  it("renders the published copy instead of the live chat body, and leaves the offline-host banner to the copy tile", async () => {
    testState.unreachableHostIds.add(CHAT.hostId);
    testState.sessionHostId = "host-B";
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector(
          `[data-testid="tile-${PUBLISHED_COPY_TILE_ID}"]`,
        ),
      ).not.toBeNull();
    });
    // Nothing answered for this chat, so the banner is about the HOST - and
    // the published-chat tile draws that one itself from the owner's
    // reachability (`published-chat-tile.test.tsx`). A canvas banner here
    // was the second of two identical "Bound host is offline" bars.
    expect(
      container.querySelector(`[data-testid="chat-dead-tile-${CHAT.id}"]`),
    ).toBeNull();
    // The live chat body must NOT render alongside the copy.
    expect(
      container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
    ).toBeNull();
  });

  it("names the published copy's owner while the tab renders it, and nothing once the live body replaces it", async () => {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "U", email: "u@example.com" },
        { userId: "user-1", username: "U" },
        [],
      );
    onTestFinished(() => {
      useAuthStore.getState().setSignedOut();
    });
    testState.unreachableHostIds.add(CHAT.hostId);
    testState.sessionHostId = "host-B";
    seedCanvas([CHAT], CHAT.instanceId);
    const read = () =>
      readChatTileSurfaceOwner({
        epicId: "epic-1",
        chatId: CHAT.id,
        hostId: CHAT.hostId,
        ownerUserId: undefined,
        instanceId: CHAT.instanceId,
      });
    const { container, rerender, unmount } = render(
      groupView([CHAT], CHAT.instanceId, true),
    );
    await waitFor(() => {
      expect(
        container.querySelector(
          '[data-testid="tile-published-chat:epic-1:user-1:chat-1"]',
        ),
      ).not.toBeNull();
    });
    expect(read()).toBe("user-1");

    testState.unreachableHostIds.delete(CHAT.hostId);
    rerender(groupView([CHAT], CHAT.instanceId, true));
    await waitFor(() => {
      expect(read()).toBeNull();
    });

    testState.unreachableHostIds.add(CHAT.hostId);
    rerender(groupView([CHAT], CHAT.instanceId, true));
    await waitFor(() => {
      expect(read()).toBe("user-1");
    });
    unmount();
    expect(read()).toBeNull();
  });

  it("flips back to the live chat surface when the bound host returns", async () => {
    testState.unreachableHostIds.add(CHAT.hostId);
    testState.sessionHostId = "host-B";
    seedCanvas([CHAT], CHAT.instanceId);
    const { container, rerender } = render(
      groupView([CHAT], CHAT.instanceId, true),
    );
    await waitFor(() => {
      expect(
        container.querySelector(
          `[data-testid="tile-${PUBLISHED_COPY_TILE_ID}"]`,
        ),
      ).not.toBeNull();
    });

    testState.unreachableHostIds.delete(CHAT.hostId);
    rerender(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });
    expect(
      container.querySelector(`[data-testid="tile-${PUBLISHED_COPY_TILE_ID}"]`),
    ).toBeNull();
    expect(
      container.querySelector(`[data-testid="chat-dead-tile-${CHAT.id}"]`),
    ).toBeNull();
  });

  it("keeps the live surface when the canvas host is unknown and the copy cannot be identified", async () => {
    testState.unreachableHostIds.add(CHAT.hostId);
    testState.sessionHostId = null;
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });
    expect(
      container.querySelector(`[data-testid="tile-${PUBLISHED_COPY_TILE_ID}"]`),
    ).toBeNull();
  });

  it("keeps the live surface when the unreachable chat host is also the canvas host", async () => {
    testState.unreachableHostIds.add(CHAT.hostId);
    testState.sessionHostId = CHAT.hostId;
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });
    expect(
      container.querySelector(`[data-testid="tile-${PUBLISHED_COPY_TILE_ID}"]`),
    ).toBeNull();
  });

  it("shows the lock icon on the live chat tab's strip entry while unreachable", async () => {
    testState.unreachableHostIds.add(CHAT.hostId);
    testState.sessionHostId = "host-B";
    seedCanvas([CHAT], CHAT.instanceId);
    const { container, rerender } = render(
      groupView([CHAT], CHAT.instanceId, true),
    );

    await waitFor(() => {
      expect(
        container.querySelector(
          `[data-testid="tab-live-chat-lock-${CHAT.instanceId}"]`,
        ),
      ).not.toBeNull();
    });

    testState.unreachableHostIds.delete(CHAT.hostId);
    rerender(groupView([CHAT], CHAT.instanceId, true));
    await waitFor(() => {
      expect(
        container.querySelector(
          `[data-testid="tab-live-chat-lock-${CHAT.instanceId}"]`,
        ),
      ).toBeNull();
    });
  });

  it("drops the instance from hosted-surface membership while the fallback is active (switch ON)", async () => {
    testState.stableTileSurfaceHostEnabled = true;
    testState.unreachableHostIds.add(CHAT.hostId);
    testState.sessionHostId = "host-B";
    seedHostedTopLevelTab();
    seedCanvas([CHAT], CHAT.instanceId);
    const { container, rerender } = render(
      groupView([CHAT], CHAT.instanceId, true),
    );

    // Inline copy renders; no slot, no hosted membership - membership keeping
    // the instance would leave the environment registry holding a stale
    // visible snapshot from the unmounted slot ("removal only by membership"),
    // painting the live body over the copy.
    await waitFor(() => {
      expect(
        container.querySelector(
          `[data-testid="tile-${PUBLISHED_COPY_TILE_ID}"]`,
        ),
      ).not.toBeNull();
    });
    expect(
      container.querySelector('[data-testid="tile-surface-slot"]'),
    ).toBeNull();
    expect(getTileSurfaceMembership().has(CHAT.instanceId)).toBe(false);

    // Host returns: hosted routing resumes and membership re-admits.
    testState.unreachableHostIds.delete(CHAT.hostId);
    rerender(groupView([CHAT], CHAT.instanceId, true));
    await waitFor(() => {
      expect(
        container.querySelector('[data-testid="tile-surface-slot"]'),
      ).not.toBeNull();
    });
    expect(getTileSurfaceMembership().has(CHAT.instanceId)).toBe(true);
    expect(isChatRemoteDeleted(CHAT.instanceId)).toBe(false);
  });
});

// The reachable-owner view arm: a REACHABLE host can still have
// nothing to serve for a specific chat (`chat.subscribe` terminates
// `CHAT_NOT_VISIBLE` - a leased identity that never adopted this chat's
// rows, among other causes). Same substitution shape as the unreachable
// arm above, reusing the SAME banner + published-copy ladder - extended
// gate, not a parallel path.
describe("<TabGroupView /> published-copy fallback for a confirmed-absent chat on a reachable host", () => {
  afterEach(() => {
    cleanup();
    testState.mounts.clear();
    testState.unmounts.clear();
    testState.missingArtifactIds.clear();
    testState.unreachableHostIds.clear();
    testState.fatalCloseCodeByChatId.clear();
    testState.cloudKnownChatIds.clear();
    testState.otherCloudRows.length = 0;
    testState.collaboratorChatHostById.clear();
    testState.chatRetractionByChatId.clear();
    testState.sessionHostId = null;
    testState.stableTileSurfaceHostEnabled = false;
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    tabCommandCoordinator.resetReconciliationForTesting();
    resetChatRemoteDeletionRegistryForTesting();
    resetTileSurfaceMembershipForTesting();
    resetTileSurfaceEnvironmentRegistryForTesting();
  });

  const PUBLISHED_COPY_TILE_ID = "published-chat:epic-1:user-1:chat-1";

  it("substitutes the published copy + dead-tile banner (chat-not-visible reason) for a cross-host confirmed-absent chat", async () => {
    // Host is NOT in unreachableHostIds - reachable, but this chat's own
    // session already terminated CHAT_NOT_VISIBLE (chat-tile.tsx would
    // have attempted the open first; this test starts from that landed
    // state, the same way `useExistingChatSessionClosure` observes it).
    testState.fatalCloseCodeByChatId.set(CHAT.id, "CHAT_NOT_VISIBLE");
    testState.sessionHostId = "host-B";
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector(
          `[data-testid="tile-${PUBLISHED_COPY_TILE_ID}"]`,
        ),
      ).not.toBeNull();
    });
    const banner = container.querySelector(
      `[data-testid="chat-dead-tile-${CHAT.id}"]`,
    );
    expect(banner).not.toBeNull();
    expect(banner?.getAttribute("data-reason")).toBe("chat-not-visible");
    // The owner the opening row resolved rides into the banner - the ref in
    // PUBLISHED_COPY_TILE_ID names user-1, and the banner's ownership
    // verdict must come from that same row rather than a second lookup.
    expect(banner?.getAttribute("data-source-owner")).toBe("user-1");
    // The live chat body must NOT render alongside the copy.
    expect(
      container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
    ).toBeNull();
  });

  describe("when the bot may have moved to another computer", () => {
    const NEW_HOST = "host-new";

    afterEach(() => {
      testState.refetchCloudChats = () => Promise.resolve();
      testState.fatalCloseHostId = null;
      resetChatLiveMovesForTests();
    });

    /** The open tab's chat, refused by its own host, over a held cloud read. */
    function renderRefusedChat(): PromiseWithResolvers<void> {
      const answer = Promise.withResolvers<void>();
      testState.refetchCloudChats = vi.fn(() => answer.promise);
      testState.fatalCloseCodeByChatId.set(CHAT.id, "CHAT_NOT_VISIBLE");
      testState.fatalCloseHostId = CHAT.hostId;
      testState.sessionHostId = "host-B";
      seedCanvas([CHAT], CHAT.instanceId);
      render(
        <QueryClientProvider client={routingMenuQueryClient}>
          <TooltipProvider>
            <PaneVisibilityContext.Provider value>
              <LivePaneView />
            </PaneVisibilityContext.Provider>
          </TooltipProvider>
        </QueryClientProvider>,
      );
      return answer;
    }

    function tabHostIds(): ReadonlyArray<string | undefined> {
      const canvas = useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID];
      return Object.values(canvas?.tilesByInstanceId ?? {}).map(
        (tile) => tile?.hostId,
      );
    }

    it("keeps the source tab's live surface, reading nothing, while its own move is in flight", () => {
      beginChatLiveMove({
        epicId: "epic-1",
        chatId: CHAT.id,
        sourceHostId: CHAT.hostId,
        targetHostId: NEW_HOST,
        targetLabel: null,
        carriedMessages: null,
        carriedTranscriptWindow: null,
        retry: null,
      });

      renderRefusedChat();

      expect(screen.getByTestId(`tile-${CHAT.id}`)).toBeTruthy();
      expect(testState.mounts.has(PUBLISHED_COPY_TILE_ID)).toBe(false);
      expect(testState.refetchCloudChats).not.toHaveBeenCalled();
    });

    it("follows it to the new computer without ever drawing the published copy", async () => {
      const answer = renderRefusedChat();
      expect(screen.getByTestId(`tile-${CHAT.id}`)).toBeTruthy();

      testState.otherCloudRows.push(
        cloudRow(CHAT.id, "user-1", NEW_HOST, true),
      );
      await act(async () => {
        answer.resolve();
        await answer.promise;
      });

      await waitFor(() => {
        expect(tabHostIds()).toEqual([NEW_HOST]);
      });
      expect(testState.mounts.has(PUBLISHED_COPY_TILE_ID)).toBe(false);
      expect(screen.queryByTestId(`chat-dead-tile-${CHAT.id}`)).toBeNull();
      expect(testState.refetchCloudChats).toHaveBeenCalledTimes(1);
    });

    it("draws the published copy only once the read finds no other owner", async () => {
      const answer = renderRefusedChat();
      expect(testState.mounts.has(PUBLISHED_COPY_TILE_ID)).toBe(false);

      await act(async () => {
        answer.resolve();
        await answer.promise;
      });

      await waitFor(() => {
        expect(
          screen.getByTestId(`tile-${PUBLISHED_COPY_TILE_ID}`),
        ).toBeTruthy();
      });
      expect(tabHostIds()).toEqual([CHAT.hostId]);
    });
  });

  it("keeps the live (generic-error) surface for a SAME-HOST confirmed-absent chat", async () => {
    testState.fatalCloseCodeByChatId.set(CHAT.id, "CHAT_NOT_VISIBLE");
    testState.sessionHostId = CHAT.hostId;
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });
    expect(
      container.querySelector(`[data-testid="tile-${PUBLISHED_COPY_TILE_ID}"]`),
    ).toBeNull();
  });

  it("does NOT substitute for an unrelated fatal close (e.g. CHAT_INVALID) - only CHAT_NOT_VISIBLE triggers this arm", async () => {
    testState.fatalCloseCodeByChatId.set(CHAT.id, "CHAT_INVALID");
    testState.sessionHostId = "host-B";
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });
    expect(
      container.querySelector(`[data-testid="tile-${PUBLISHED_COPY_TILE_ID}"]`),
    ).toBeNull();
  });

  it("flips to the live surface once the confirmed-absent signal clears (e.g. a fresh subscribe attempt)", async () => {
    testState.fatalCloseCodeByChatId.set(CHAT.id, "CHAT_NOT_VISIBLE");
    testState.sessionHostId = "host-B";
    seedCanvas([CHAT], CHAT.instanceId);
    const { container, rerender } = render(
      groupView([CHAT], CHAT.instanceId, true),
    );
    await waitFor(() => {
      expect(
        container.querySelector(
          `[data-testid="tile-${PUBLISHED_COPY_TILE_ID}"]`,
        ),
      ).not.toBeNull();
    });

    testState.fatalCloseCodeByChatId.delete(CHAT.id);
    rerender(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });
    expect(
      container.querySelector(`[data-testid="tile-${PUBLISHED_COPY_TILE_ID}"]`),
    ).toBeNull();
  });
});

// A chat on the canvas host with no local record can still be a healthy
// cloud-known chat. Creation stopped projecting into the epic doc and
// `ChatDocEntrySweep` deletes every entry whose publication it proves.
// So the cloud row now supplies the copy's OWNER while the trigger must
// be an honest absence signal: an unreachable owner, or the host's own
// `CHAT_NOT_VISIBLE` terminate (which `chat-tile.tsx` can now produce for
// this shape, because its record gate was widened to let a cloud-known
// chat subscribe).
describe("<TabGroupView /> published-copy fallback for a chat opened by address", () => {
  const OWNER_B = "owner-b";
  const PUBLIC_ID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
  const ADDRESS = { epicId: "epic-1", chatId: CHAT.id, hostId: CHAT.hostId };
  const OWNER_B_COPY = "tile-published-chat:epic-1:owner-b:chat-1";
  const request =
    vi.fn<(method: string, params: unknown) => Promise<unknown>>();
  const { answerReference } = createReferenceHost(request);
  const agentOfOwnerB = referencedAgent({
    taskId: ADDRESS.epicId,
    chatId: ADDRESS.chatId,
    ownerUserId: OWNER_B,
    ownerHostId: ADDRESS.hostId,
    publicId: PUBLIC_ID,
  });

  function publishedTiles(
    container: HTMLElement,
  ): ReadonlyArray<string | null> {
    return [
      ...container.querySelectorAll('[data-testid^="tile-published-chat:"]'),
    ].map((tile) => tile.getAttribute("data-testid"));
  }

  /** The host answers nothing asked from here on until the release is called. */
  function holdAnswers(): () => void {
    const answer = request.getMockImplementation();
    if (answer === undefined) throw new Error("the host answers nothing");
    const gate = Promise.withResolvers<void>();
    request.mockImplementation(async (method, params) => {
      await gate.promise;
      return answer(method, params);
    });
    return () => {
      gate.resolve();
    };
  }

  /** The open of the address held for owner B, confirmed or not yet. */
  function holdAddress(checked: boolean): void {
    __resetChatOpenExpectationsForTests();
    fileOverSeededCanvas(
      { ownerUserId: OWNER_B, publicId: PUBLIC_ID },
      PUBLIC_ID,
    );
    const entry = readChatOpenExpectation(ADDRESS);
    if (entry === null) throw new Error("no expectation is held");
    if (checked) markChatOpenExpectationChecked(ADDRESS, entry.token);
  }

  beforeEach(() => {
    // The host serving the canvas has refused the chat, and the task's
    // projection holds no record of it.
    testState.tileSessionAddresses.set(CHAT.instanceId, CHAT.id);
    testState.missingArtifactIds.add(CHAT.id);
    testState.sessionHostId = CHAT.hostId;
    testState.fatalCloseCodeByChatId.set(CHAT.id, "CHAT_NOT_VISIBLE");
    testState.sessionHostClient = createReferenceHostClient(
      request,
      CHAT.hostId,
    );
    recordNegotiatedHostMethods(CHAT.hostId, ["agent.resolveReference"]);
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "U", email: "u@example.com" },
        { userId: "user-1", username: "U" },
        [],
      );
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(VIEW_TAB_ID, ADDRESS.epicId, "Epic 1");
    holdAddress(true);
    seedCanvas([CHAT], CHAT.instanceId);
  });

  afterEach(() => {
    cleanup();
    request.mockReset();
    testState.tileSessionAddresses.clear();
    routingMenuQueryClient.clear();
    resetNegotiatedManifests();
    __resetChatOpenExpectationsForTests();
    useAuthStore.getState().setSignedOut();
    testState.mounts.clear();
    testState.unmounts.clear();
    testState.missingArtifactIds.clear();
    testState.fatalCloseCodeByChatId.clear();
    testState.cloudKnownChatIds.clear();
    testState.otherCloudRows.length = 0;
    testState.sessionHostId = null;
    testState.sessionHostClient = null;
    testState.ownerPoolState = null;
    resetHostOlderThanDataRefusalsForTests();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    tabCommandCoordinator.resetReconciliationForTesting();
    resetChatRemoteDeletionRegistryForTesting();
    resetTileSurfaceMembershipForTesting();
    resetTileSurfaceEnvironmentRegistryForTesting();
  });

  it("does not read the viewer's own row under that chat id: it asks again, and reads the copy of the owner the open names", async () => {
    testState.cloudKnownChatIds.add(CHAT.id);
    answerReference(agentOfOwnerB, {});
    const release = holdAnswers();

    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(request).toHaveBeenCalledWith("agent.resolveReference", {
        taskId: ADDRESS.epicId,
        text: PUBLIC_ID,
      });
    });
    expect(publishedTiles(container)).toEqual([]);

    act(release);

    await waitFor(() => {
      expect(publishedTiles(container)).toEqual([OWNER_B_COPY]);
    });
    expect(
      screen
        .getByTestId(`chat-dead-tile-${CHAT.id}`)
        .getAttribute("data-source-owner"),
    ).toBe(OWNER_B);
    expect([...testState.mounts.keys()]).not.toContain(
      "published-chat:epic-1:user-1:chat-1",
    );
  });

  it("reads the cloud row of the owner and host the open names, past the viewer's own, and asks nothing", async () => {
    testState.cloudKnownChatIds.add(CHAT.id);
    testState.otherCloudRows.push(
      cloudRow(CHAT.id, OWNER_B, CHAT.hostId, false),
    );
    answerReference("none", {});

    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(publishedTiles(container)).toEqual([OWNER_B_COPY]);
    });
    expect(request).not.toHaveBeenCalled();
  });

  it("does not take that owner's row from another host: the owner comes from asking again", async () => {
    testState.otherCloudRows.push(cloudRow(CHAT.id, OWNER_B, "host-C", false));
    answerReference("none", {});

    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(request).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(routingMenuQueryClient.isFetching()).toBe(0);
    });
    expect(publishedTiles(container)).toEqual([]);
  });

  describe("once a projection row for the chat id arrives on the open tab, and the tab's host, not the canvas's, goes unreachable", () => {
    const CANVAS_HOST = "host-B";

    beforeEach(() => {
      testState.sessionHostId = CANVAS_HOST;
      testState.fatalCloseCodeByChatId.clear();
      testState.sessionHostClient = createReferenceHostClient(
        request,
        CANVAS_HOST,
      );
      recordNegotiatedHostMethods(CANVAS_HOST, ["agent.resolveReference"]);
    });

    afterEach(() => {
      testState.artifactRows.clear();
      testState.unreachableHostIds.clear();
    });

    /** Opens the tab with no row and its host up, then lands `row` as it drops. */
    function openThenLoseItsHost(row: {
      readonly userId: string;
      readonly hostId: string;
    }): HTMLElement {
      const { container, rerender } = render(
        groupView([CHAT], CHAT.instanceId, true),
      );
      expect(publishedTiles(container)).toEqual([]);
      testState.artifactRows.set(CHAT.id, row);
      testState.unreachableHostIds.add(CHAT.hostId);
      rerender(groupView([CHAT], CHAT.instanceId, true));
      return container;
    }

    const OTHER_ROWS = [
      ["another owner at the tab's host", "owner-a", CHAT.hostId],
      ["the address's owner on another host", OWNER_B, "host-C"],
    ] as const;

    it.each(OTHER_ROWS)(
      "builds no copy from a row of %s: the owner is asked again, and the copy is that answer's",
      async (_row, userId, hostId) => {
        answerReference(agentOfOwnerB, {});
        const release = holdAnswers();

        const container = openThenLoseItsHost({ userId, hostId });

        expect(publishedTiles(container)).toEqual([]);
        await waitFor(() => {
          expect(request).toHaveBeenCalledWith("agent.resolveReference", {
            taskId: ADDRESS.epicId,
            text: PUBLIC_ID,
          });
        });

        act(release);

        await waitFor(() => {
          expect(publishedTiles(container)).toEqual([OWNER_B_COPY]);
        });
        expect([...testState.mounts.keys()]).not.toContain(
          "published-chat:epic-1:owner-a:chat-1",
        );
      },
    );

    it.each(OTHER_ROWS)(
      "draws no copy at all beside a row of %s when asking again names no one",
      async (_row, userId, hostId) => {
        answerReference("none", {});

        const container = openThenLoseItsHost({ userId, hostId });

        await waitFor(() => {
          expect(request).toHaveBeenCalledTimes(1);
        });
        await waitFor(() => {
          expect(routingMenuQueryClient.isFetching()).toBe(0);
        });
        expect(publishedTiles(container)).toEqual([]);
      },
    );

    it("takes a row at the address's own owner and host, asking nothing", async () => {
      answerReference("none", {});

      const container = openThenLoseItsHost({
        userId: OWNER_B,
        hostId: CHAT.hostId,
      });

      await waitFor(() => {
        expect(publishedTiles(container)).toEqual([OWNER_B_COPY]);
      });
      expect(request).not.toHaveBeenCalled();
    });
  });

  describe("a published copy needs the open confirmed, by every arm that substitutes one", () => {
    const CROSS_HOST = "host-B";
    const CONFIRMATIONS = [
      ["not yet confirmed", false],
      ["confirmed", true],
    ] as const;

    function liveSurface(container: HTMLElement): Element | null {
      return container.querySelector(`[data-testid="tile-${CHAT.id}"]`);
    }

    /** What the tab shows once it has settled: the live surface, or a copy. */
    async function settledOn(
      container: HTMLElement,
      checked: boolean,
      copy: string,
    ): Promise<void> {
      if (checked) {
        await waitFor(() => {
          expect(publishedTiles(container)).toEqual([copy]);
        });
        return;
      }
      await waitFor(() => {
        expect(liveSurface(container)).not.toBeNull();
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(publishedTiles(container)).toEqual([]);
      expect(
        container.querySelector(`[data-testid="chat-dead-tile-${CHAT.id}"]`),
      ).toBeNull();
    }

    /** The task is served by another host, and the chat's row is the open's owner's. */
    function servedByAnotherHost(): void {
      testState.sessionHostId = CROSS_HOST;
      testState.sessionHostClient = createReferenceHostClient(
        request,
        CROSS_HOST,
      );
      recordNegotiatedHostMethods(CROSS_HOST, ["agent.resolveReference"]);
      testState.artifactRows.set(CHAT.id, {
        userId: OWNER_B,
        hostId: CHAT.hostId,
      });
    }

    afterEach(() => {
      testState.artifactRows.clear();
      testState.unreachableHostIds.clear();
    });

    it("withholds a pending sibling's copy after the other instance matches", async () => {
      seedCanvas([CHAT], CHAT.instanceId);
      holdAddress(false);
      const sibling = placeSecondTileOfSeededAddress({
        ...CHAT,
        instanceId: "pending-copy-sibling",
      });
      const entry = readChatOpenExpectation(ADDRESS);
      if (entry === null) throw new Error("no expectation is held");
      markChatOpenInstanceMatched(ADDRESS, entry.token, CHAT.instanceId);
      servedByAnotherHost();
      testState.fatalCloseCodeByChatId.clear();
      testState.unreachableHostIds.add(CHAT.hostId);
      const tabs = [CHAT, sibling];
      const { container, rerender } = render(
        groupView(tabs, sibling.instanceId, true),
      );

      await settledOn(container, false, OWNER_B_COPY);

      rerender(groupView(tabs, CHAT.instanceId, true));
      await settledOn(container, true, OWNER_B_COPY);
    });

    it.each(CONFIRMATIONS)(
      "same-host absence with a cloud row, %s",
      async (_name, checked) => {
        holdAddress(checked);
        testState.cloudKnownChatIds.add(CHAT.id);
        answerReference(agentOfOwnerB, {});

        const { container } = render(groupView([CHAT], CHAT.instanceId, true));

        await settledOn(container, checked, OWNER_B_COPY);
      },
    );

    it.each(CONFIRMATIONS)(
      "cross-host absence the host's own CHAT_NOT_VISIBLE states, %s",
      async (_name, checked) => {
        holdAddress(checked);
        servedByAnotherHost();

        const { container } = render(groupView([CHAT], CHAT.instanceId, true));

        await settledOn(container, checked, OWNER_B_COPY);
      },
    );

    it.each(CONFIRMATIONS)(
      "cross-host absence of an unreachable owner, %s",
      async (_name, checked) => {
        holdAddress(checked);
        servedByAnotherHost();
        testState.fatalCloseCodeByChatId.clear();
        testState.unreachableHostIds.add(CHAT.hostId);

        const { container } = render(groupView([CHAT], CHAT.instanceId, true));

        await settledOn(container, checked, OWNER_B_COPY);
      },
    );

    it.each(CONFIRMATIONS)(
      "a ready owner with a recorded refusal of the store, %s",
      async (_name, checked) => {
        const tagged: EpicCanvasTileRef = { ...CHAT, ownerUserId: OWNER_B };
        seedCanvas([tagged], tagged.instanceId);
        holdAddress(checked);
        testState.fatalCloseCodeByChatId.clear();
        testState.missingArtifactIds.clear();
        testState.ownerPoolState = "ready";
        recordHostOlderThanDataRefusal({
          hostId: CHAT.hostId,
          epicId: ADDRESS.epicId,
          hostVersion: null,
          now: 1,
        });
        seedCanvas([tagged], tagged.instanceId);

        const { container } = render(
          groupView([tagged], tagged.instanceId, true),
        );

        await settledOn(container, checked, OWNER_B_COPY);
      },
    );

    describe("the copy's owner is the one the open verified, and no tile tagged with another owner shows one", () => {
      const OWNER_A = "owner-a";
      const ARMS = [
        {
          arm: "same-host absence with a cloud row",
          untagged: true,
          ordinaryA: "tile-published-chat:epic-1:user-1:chat-1",
          arrange: (): void => {
            testState.cloudKnownChatIds.add(CHAT.id);
            answerReference(agentOfOwnerB, {});
          },
        },
        {
          arm: "cross-host absence the host's own CHAT_NOT_VISIBLE states",
          untagged: true,
          ordinaryA: OWNER_B_COPY,
          arrange: servedByAnotherHost,
        },
        {
          arm: "a ready owner with a recorded refusal of the store",
          untagged: false,
          ordinaryA: "tile-published-chat:epic-1:owner-a:chat-1",
          arrange: (): void => {
            testState.fatalCloseCodeByChatId.clear();
            testState.missingArtifactIds.clear();
            testState.ownerPoolState = "ready";
            recordHostOlderThanDataRefusal({
              hostId: CHAT.hostId,
              epicId: ADDRESS.epicId,
              hostVersion: null,
              now: 1,
            });
          },
        },
      ] as const;
      /**
       * A tile tagged with another owner cannot stand beside the open: it
       * forfeits the open as it arrives, and renders as it would had no open
       * ever been held.
       */
      const TILES = [
        { tile: "untagged", tag: undefined, held: true, copy: true },
        {
          tile: "tagged with the verified owner",
          tag: OWNER_B,
          held: true,
          copy: true,
        },
        {
          tile: "tagged with another owner, arriving while the open is held",
          tag: OWNER_A,
          held: true,
          copy: "ordinary",
        },
        {
          tile: "tagged with another owner, with no open ever held",
          tag: OWNER_A,
          held: false,
          copy: "ordinary",
        },
      ] as const;
      const ROWS = ARMS.flatMap(({ arm, untagged, ordinaryA, arrange }) =>
        TILES.filter(({ tag }) => tag !== undefined || untagged).map(
          ({ tile, tag, held, copy }) => ({
            arm,
            tile,
            tag,
            held,
            copy: copy === "ordinary" ? ordinaryA : copy,
            arrange,
          }),
        ),
      );

      it.each(ROWS)(
        "$arm, on a tile $tile",
        async ({ tag, held, copy, arrange }) => {
          __resetChatOpenExpectationsForTests();
          const tile: EpicCanvasTileRef =
            tag === undefined ? CHAT : { ...CHAT, ownerUserId: tag };
          const forfeited = held && tag === OWNER_A;
          // The open is filed over the tile it stands on, as its own open placed it.
          if (held && !forfeited) seedCanvas([tile], tile.instanceId);
          if (held) holdAddress(true);
          arrange();
          // The open's own tile is still on the canvas when the tile tagged
          // with another owner arrives beside it.
          seedCanvas(
            forfeited
              ? [{ ...CHAT, instanceId: HELD_OPEN_TILE }, tile]
              : [tile],
            tile.instanceId,
          );
          expect(readChatOpenExpectation(ADDRESS) === null).toBe(
            forfeited || !held,
          );

          const { container } = render(
            groupView([tile], tile.instanceId, true),
          );

          await settledOn(container, true, copy === true ? OWNER_B_COPY : copy);
        },
      );
    });

    describe("a chat tile whose binding has selected no session yet, beside the chat's own session closed as absent", () => {
      const tagged: EpicCanvasTileRef = { ...CHAT, ownerUserId: OWNER_B };

      /**
       * The real registry holds the chat's bare session on its host, built
       * under the open the address now holds, and it carries the host's own
       * statement that the chat is absent.
       */
      function bareSessionClosedAsAbsent(): void {
        const token = readChatOpenExpectation(ADDRESS)?.token;
        // A session built with no open held ends its scope in "no-expectation".
        const bare = createChatHandle({
          instanceId: null,
          servingHostId: CHAT.hostId,
          scopeKey: `clicked-owner:pool-chat\u0000${token ?? "no-expectation"}`,
          expectedOwnerUserId: null,
        });
        bare.callbacks.onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            signInVerdict: null,
            details: closedWith("CHAT_NOT_VISIBLE", null),
          },
          null,
          null,
        );
      }

      beforeEach(() => {
        testState.useActualChatSessionRegistry = true;
        testState.fatalCloseCodeByChatId.clear();
        testState.tileSessionAddresses.delete(CHAT.instanceId);
        servedByAnotherHost();
        holdAddress(true);
        bareSessionClosedAsAbsent();
      });

      afterEach(() => {
        testState.useActualChatSessionRegistry = false;
        testState.tileSessionAddresses.clear();
      });

      it("substitutes nothing for a fresh tile, and reads its own session's close once its binding records it", async () => {
        // The open is filed over the tagged tile, and the session closed under it.
        __resetChatOpenExpectationsForTests();
        seedCanvas([tagged], tagged.instanceId);
        holdAddress(true);
        bareSessionClosedAsAbsent();
        const { container, rerender } = render(
          groupView([tagged], tagged.instanceId, true),
        );

        await settledOn(container, false, OWNER_B_COPY);

        testState.tileSessionAddresses.set(tagged.instanceId, CHAT.id);
        rerender(groupView([tagged], tagged.instanceId, true));
        await settledOn(container, true, OWNER_B_COPY);
      });

      describe("the same fixture with and without an open by address", () => {
        /** A fresh tile of the chat, the task served by another host: the chat's own session is the only one that says it is absent. */
        function freshTile(held: boolean): HTMLElement {
          __resetChatOpenExpectationsForTests();
          if (held) holdAddress(true);
          bareSessionClosedAsAbsent();
          seedCanvas([CHAT], CHAT.instanceId);
          return render(groupView([CHAT], CHAT.instanceId, true)).container;
        }

        it("shows the published copy when no open by address is held, as it does without one: the chat's shared session is read", async () => {
          const container = freshTile(false);

          await waitFor(() => {
            expect(publishedTiles(container)).toEqual([OWNER_B_COPY]);
          });
        });

        it("keeps the ordinary surface when an open by address is held: the shared session's close is not read before the tile's binding records one", async () => {
          const container = freshTile(true);

          await waitFor(() => {
            expect(liveSurface(container)).not.toBeNull();
          });
          await act(async () => {
            await Promise.resolve();
          });
          expect(publishedTiles(container)).toEqual([]);
        });
      });

      it("substitutes nothing for the duplicate of a tab whose tile recorded its session", async () => {
        seedCanvas([tagged], tagged.instanceId);
        testState.tileSessionAddresses.set(tagged.instanceId, CHAT.id);
        const duplicateTabId = useEpicCanvasStore
          .getState()
          .duplicateTab(VIEW_TAB_ID);
        if (duplicateTabId === null)
          throw new Error("the tab was not duplicated");
        const duplicate = Object.values(
          useEpicCanvasStore.getState().canvasByTabId[duplicateTabId]
            ?.tilesByInstanceId ?? {},
        ).find((ref) => ref?.id === CHAT.id);
        if (duplicate === undefined) throw new Error("the tile was not copied");
        expect(duplicate.instanceId).not.toBe(tagged.instanceId);
        // The duplicate is the tab on show.
        seedCanvas([duplicate], duplicate.instanceId);

        const { container } = render(
          groupView([duplicate], duplicate.instanceId, true),
        );

        await settledOn(container, false, OWNER_B_COPY);
      });

      it("substitutes nothing for a tile restored on a canvas after it was closed", async () => {
        seedCanvas([tagged, SPEC], tagged.instanceId);
        testState.tileSessionAddresses.set(tagged.instanceId, CHAT.id);
        useEpicCanvasStore
          .getState()
          .closeCanvasTab(VIEW_TAB_ID, "group-1", tagged.instanceId);
        testState.tileSessionAddresses.clear();
        // Closing the tile let go of the open its address held: the same
        // open is held again, and the chat's session closed under it.
        holdAddress(true);
        bareSessionClosedAsAbsent();
        // The persisted layout puts the tile back under the id it had.
        seedCanvas([tagged, SPEC], tagged.instanceId);

        const { container } = render(
          groupView([tagged, SPEC], tagged.instanceId, true),
        );

        await settledOn(container, false, OWNER_B_COPY);
      });
    });
  });
});

describe("<TabGroupView /> published-copy fallback for a same-host chat with no local record (tickets 36 + 49)", () => {
  beforeEach(() => {
    testState.missingArtifactIds.clear();
    testState.unreachableHostIds.clear();
    testState.fatalCloseCodeByChatId.clear();
    testState.cloudKnownChatIds.clear();
    testState.collaboratorChatHostById.clear();
    testState.cloudListState = "success";
    testState.chatRecordListAuthoritative = true;
    testState.chatRetractionByChatId.clear();
    testState.sessionHostId = null;
  });

  afterEach(() => {
    cleanup();
    testState.mounts.clear();
    testState.unmounts.clear();
    testState.missingArtifactIds.clear();
    testState.unreachableHostIds.clear();
    testState.fatalCloseCodeByChatId.clear();
    testState.cloudKnownChatIds.clear();
    testState.collaboratorChatHostById.clear();
    testState.chatRetractionByChatId.clear();
    testState.sessionHostId = null;
    testState.stableTileSurfaceHostEnabled = false;
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    tabCommandCoordinator.resetReconciliationForTesting();
    resetChatRemoteDeletionRegistryForTesting();
    resetTileSurfaceMembershipForTesting();
    resetTileSurfaceEnvironmentRegistryForTesting();
  });

  const PUBLISHED_COPY_TILE_ID = "published-chat:epic-1:user-1:chat-1";

  // This assertion is the INVERSE of the one that shipped first
  // ("substitutes for a same-host chat with no local record that is still
  // cloud-known"), which codified the defect: post-sweep that shape is every
  // healthy migrated chat, and substituting locked each one read-only on its
  // own connected host.
  it("keeps the LIVE chat surface for a same-host record-less cloud-known chat while its owner is REACHABLE", async () => {
    testState.missingArtifactIds.add(CHAT.id);
    testState.sessionHostId = CHAT.hostId;
    testState.cloudKnownChatIds.add(CHAT.id);
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    // The live tile mounts, so `chat-tile.tsx` gets to attempt
    // `chat.subscribe` at all - which is what makes the CHAT_NOT_VISIBLE
    // terminate below reachable as a signal.
    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });
    expect(
      container.querySelector(`[data-testid="tile-${PUBLISHED_COPY_TILE_ID}"]`),
    ).toBeNull();
    expect(
      container.querySelector(`[data-testid="chat-dead-tile-${CHAT.id}"]`),
    ).toBeNull();
    // Not reaped either - the cloud row still exempts it from
    // `computeIsRemoteDeleted`, which is the other way this tab could have
    // lost its live body.
    expect(
      container.querySelector('[data-testid="deleted-node-body"]'),
    ).toBeNull();
  });

  it("still substitutes the locked published copy when the same-host owner is UNREACHABLE", async () => {
    testState.missingArtifactIds.add(CHAT.id);
    testState.sessionHostId = CHAT.hostId;
    testState.unreachableHostIds.add(CHAT.hostId);
    testState.cloudKnownChatIds.add(CHAT.id);
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector(
          `[data-testid="tile-${PUBLISHED_COPY_TILE_ID}"]`,
        ),
      ).not.toBeNull();
    });
    // SAME host, but nothing answered - reachability outranks the (absent)
    // terminate, so the reader gets the host sentence rather than a claim
    // that the history "is no longer on this host", which would assert
    // something no one has said while the host is down. The host sentence
    // is the copy tile's to draw, so the canvas mounts no banner of its own.
    expect(
      container.querySelector(`[data-testid="chat-dead-tile-${CHAT.id}"]`),
    ).toBeNull();
    expect(
      container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
    ).toBeNull();
  });

  it("substitutes for a same-host record-less chat once the REACHABLE owner's own subscribe terminates CHAT_NOT_VISIBLE", async () => {
    // The honest absence detector for a reachable owner: not "this device's
    // projection has no record" (true of every swept chat) but the host
    // itself refusing the chat. `chat-tile.tsx` produces this terminate only
    // because its record gate now lets a cloud-known chat open.
    testState.missingArtifactIds.add(CHAT.id);
    testState.sessionHostId = CHAT.hostId;
    testState.cloudKnownChatIds.add(CHAT.id);
    seedCanvas([CHAT], CHAT.instanceId);
    const { container, rerender } = render(
      groupView([CHAT], CHAT.instanceId, true),
    );
    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });

    testState.fatalCloseCodeByChatId.set(CHAT.id, "CHAT_NOT_VISIBLE");
    rerender(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector(
          `[data-testid="tile-${PUBLISHED_COPY_TILE_ID}"]`,
        ),
      ).not.toBeNull();
    });
    const banner = container.querySelector(
      `[data-testid="chat-dead-tile-${CHAT.id}"]`,
    );
    expect(banner).not.toBeNull();
    // The host the reader is connected to answered "not here" about ITSELF.
    // Its cross-host sentence ("history isn't available on <label>", "stays
    // bound to <label>") would print this machine's own label as somewhere
    // else - the 2026-08-11 lie. Separate reason, separate copy.
    expect(banner?.getAttribute("data-reason")).toBe("chat-not-on-this-host");
    expect(
      container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
    ).toBeNull();
  });

  it("reads the copy of a chat its host does not have from that host, and from Traycer cloud once the host is away", async () => {
    testState.poolConfigured = true;
    onTestFinished(() => {
      testState.poolConfigured = false;
    });
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: CHAT.hostId,
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
      ],
      readyComputers: [CHAT.hostId],
    });
    testState.missingArtifactIds.add(CHAT.id);
    testState.sessionHostId = CHAT.hostId;
    testState.cloudKnownChatIds.add(CHAT.id);
    testState.fatalCloseCodeByChatId.set(CHAT.id, "CHAT_NOT_VISIBLE");
    seedCanvas([CHAT], CHAT.instanceId);
    const { container, rerender } = render(
      groupView([CHAT], CHAT.instanceId, true),
    );
    const copy = () =>
      container.querySelector(`[data-testid="tile-${PUBLISHED_COPY_TILE_ID}"]`);
    const line = () =>
      container.querySelector(`[data-testid="chat-dead-tile-${CHAT.id}"]`);

    await waitFor(() => expect(copy()).not.toBeNull());
    expect(testState.renderedTileRefs.get(PUBLISHED_COPY_TILE_ID)?.hostId).toBe(
      CHAT.hostId,
    );
    expect(line()?.getAttribute("data-reason")).toBe("chat-not-on-this-host");

    act(() => {
      authority.goCold(CHAT.hostId);
    });
    testState.unreachableHostIds.add(CHAT.hostId);
    rerender(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() =>
      expect(
        testState.renderedTileRefs.get(PUBLISHED_COPY_TILE_ID)?.hostId,
      ).toBe(POOL_HOST_ID),
    );
    expect(copy()).not.toBeNull();
    expect(line()).toBeNull();
  });

  it("renders the deleted body once both authoritative lists answer without the same-host chat", async () => {
    // Neither reap-exempted (not cloud-known) nor live (no local record) -
    // this is what a stale persisted tab reduces to once nothing anywhere
    // attests to the chat. `computeIsRemoteDeleted` renders
    // `DeletedArtifactBody`, not a silent no-op and not the copy-ladder.
    testState.missingArtifactIds.add(CHAT.id);
    testState.sessionHostId = CHAT.hostId;
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector('[data-testid="deleted-node-body"]'),
      ).not.toBeNull();
    });
    expect(
      container.querySelector(`[data-testid="tile-${PUBLISHED_COPY_TILE_ID}"]`),
    ).toBeNull();
  });

  // A collaborator's chat owned by this host opens as a live tile with no
  // local record. A host mints its chat ids, so that row is this tile's chat.
  it("keeps the live surface for a same-host chat whose only row is a collaborator's on this host", async () => {
    testState.missingArtifactIds.add(CHAT.id);
    testState.sessionHostId = CHAT.hostId;
    testState.collaboratorChatHostById.set(CHAT.id, CHAT.hostId);
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });
    expect(
      container.querySelector('[data-testid="deleted-node-body"]'),
    ).toBeNull();
  });

  // The same id on ANOTHER host is a different chat, so it attests nothing.
  it("renders the deleted body when the only row sharing the chat id is a collaborator's on another host", async () => {
    testState.missingArtifactIds.add(CHAT.id);
    testState.sessionHostId = CHAT.hostId;
    testState.collaboratorChatHostById.set(CHAT.id, "host-elsewhere");
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector('[data-testid="deleted-node-body"]'),
      ).not.toBeNull();
    });
  });

  it("keeps the live surface while the cloud list is still resolving after restart", async () => {
    testState.missingArtifactIds.add(CHAT.id);
    testState.sessionHostId = CHAT.hostId;
    testState.cloudListState = "pending";
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });
    expect(
      container.querySelector('[data-testid="deleted-node-body"]'),
    ).toBeNull();
  });

  it("keeps the live surface when the cloud list fails transiently", async () => {
    testState.missingArtifactIds.add(CHAT.id);
    testState.sessionHostId = CHAT.hostId;
    testState.cloudListState = "error";
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });
    expect(
      container.querySelector('[data-testid="deleted-node-body"]'),
    ).toBeNull();
  });

  it("treats E_HOST_UNSUPPORTED as authoritative cloud absence on a doc-only host", async () => {
    testState.missingArtifactIds.add(CHAT.id);
    testState.sessionHostId = CHAT.hostId;
    testState.cloudListState = "unsupported";
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector('[data-testid="deleted-node-body"]'),
      ).not.toBeNull();
    });
    expect(
      container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
    ).toBeNull();
  });

  it("keeps the live surface until the local chat-record list answers after restart", async () => {
    testState.missingArtifactIds.add(CHAT.id);
    testState.sessionHostId = CHAT.hostId;
    testState.chatRecordListAuthoritative = false;
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });
    expect(
      container.querySelector('[data-testid="deleted-node-body"]'),
    ).toBeNull();
  });

  it("keeps the chat while the canvas host is unresolved", async () => {
    testState.missingArtifactIds.add(CHAT.id);
    testState.sessionHostId = null;
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });
    expect(
      container.querySelector('[data-testid="deleted-node-body"]'),
    ).toBeNull();
  });

  describe("under unarchived coverage", () => {
    beforeEach(() => {
      warmEpic("epic-1", []);
    });

    afterEach(() => {
      cleanup();
      coolAllEpics();
    });

    function renderInSession(): RenderResult {
      return render(
        <EpicSessionContext.Provider value={warmEpicHandle()}>
          {groupView([CHAT], CHAT.instanceId, true)}
        </EpicSessionContext.Provider>,
      );
    }

    function holdRetraction(
      hostId: string,
      reason: "deleted" | "revoked",
    ): void {
      act(() => {
        warmEpicHandle().store.setState({
          chatListCoverage: "unarchived",
          chatRetractions: {
            [CHAT.id]: { [hostId]: { "owner-u": reason } },
          },
        });
      });
    }

    function holdAbsent(absentIds: ReadonlySet<string>): void {
      act(() => {
        warmEpicHandle().store.setState({
          chatListCoverage: "unarchived",
          absentIds,
        });
      });
    }

    it("keeps the live surface of a record-less chat that has no removal fact", async () => {
      testState.missingArtifactIds.add(CHAT.id);
      testState.sessionHostId = CHAT.hostId;
      seedCanvas([CHAT], CHAT.instanceId);
      holdAbsent(new Set());
      const { container } = renderInSession();

      await waitFor(() => {
        expect(
          container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
        ).not.toBeNull();
      });
      expect(
        container.querySelector('[data-testid="deleted-node-body"]'),
      ).toBeNull();
    });

    it("shows the deleted body for a record-less chat whose store holds a deleted retraction", async () => {
      testState.missingArtifactIds.add(CHAT.id);
      testState.sessionHostId = CHAT.hostId;
      testState.chatRetractionByChatId.set(CHAT.id, {
        [CHAT.hostId]: "deleted",
      });
      seedCanvas([CHAT], CHAT.instanceId);
      holdRetraction(CHAT.hostId, "deleted");
      const { container } = renderInSession();

      await waitFor(() => {
        expect(
          container.querySelector('[data-testid="deleted-node-body"]'),
        ).not.toBeNull();
      });
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).toBeNull();
    });

    it("shows the no-longer-shared banner, not the deleted body, for a revoked chat", async () => {
      testState.missingArtifactIds.add(CHAT.id);
      testState.sessionHostId = CHAT.hostId;
      testState.chatRetractionByChatId.set(CHAT.id, {
        [CHAT.hostId]: "revoked",
      });
      seedCanvas([CHAT], CHAT.instanceId);
      holdRetraction(CHAT.hostId, "revoked");
      const { container } = renderInSession();

      await waitFor(() => {
        expect(
          container.querySelector(`[data-testid="chat-dead-tile-${CHAT.id}"]`),
        ).not.toBeNull();
      });
      expect(
        container.querySelector('[data-testid="deleted-node-body"]'),
      ).toBeNull();
    });

    it("shows the deleted body for a chat bound to another host, held in the projection, on this app's own delete", async () => {
      const owned: EpicCanvasTileRef = {
        id: CHAT.id,
        instanceId: CHAT.instanceId,
        type: "chat",
        name: CHAT.name,
        hostId: CHAT.hostId,
        ownerUserId: "user-1",
      };
      testState.sessionHostId = "host-other";
      seedCanvas([owned], owned.instanceId);
      act(() => {
        warmEpicHandle().store.setState({
          chatListCoverage: "unarchived",
          confirmedChatDeletions: [
            {
              ownerUserId: "user-1",
              originHostId: owned.hostId,
              chatId: owned.id,
            },
          ],
        });
      });
      const { container } = render(
        <EpicSessionContext.Provider value={warmEpicHandle()}>
          {groupView([owned], owned.instanceId, true)}
        </EpicSessionContext.Provider>,
      );

      await waitFor(() => {
        expect(
          container.querySelector('[data-testid="deleted-node-body"]'),
        ).not.toBeNull();
      });
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).toBeNull();
    });

    it("keeps the live surface of a chat on a deleted retraction of the same id's copy on another host", async () => {
      testState.sessionHostId = "host-other";
      testState.chatRetractionByChatId.set(CHAT.id, {
        "host-other": "deleted",
      });
      seedCanvas([CHAT], CHAT.instanceId);
      holdRetraction("host-other", "deleted");
      const { container } = renderInSession();

      await waitFor(() => {
        expect(
          container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
        ).not.toBeNull();
      });
      expect(
        container.querySelector('[data-testid="deleted-node-body"]'),
      ).toBeNull();
    });

    describe("an untagged tile and this app's own delete", () => {
      const ADDRESS = {
        epicId: "epic-1",
        chatId: CHAT.id,
        hostId: CHAT.hostId,
      };
      const CONFIRMED_OWNER = "owner-u";

      beforeEach(() => {
        __resetChatOpenExpectationsForTests();
      });

      afterEach(() => {
        __resetChatOpenExpectationsForTests();
      });

      function holdOwnDeleteAndRetraction(): void {
        act(() => {
          warmEpicHandle().store.setState({
            chatListCoverage: "unarchived",
            chatRetractions: {
              [CHAT.id]: { [CHAT.hostId]: { [CONFIRMED_OWNER]: "deleted" } },
            },
            confirmedChatDeletions: [
              {
                ownerUserId: CONFIRMED_OWNER,
                originHostId: CHAT.hostId,
                chatId: CHAT.id,
              },
            ],
          });
        });
      }

      function fileExpectation(): string {
        testState.sessionHostId = "host-other";
        useEpicCanvasStore
          .getState()
          .openEpicTabWithId(VIEW_TAB_ID, ADDRESS.epicId, "Epic 1");
        installChatOpenExpectation(
          ADDRESS,
          { ownerUserId: CONFIRMED_OWNER, publicId: "agt-public-1" },
          "agt-public-1",
        );
        seedCanvas([CHAT], CHAT.instanceId);
        const entry = readChatOpenExpectation(ADDRESS);
        if (entry === null) throw new Error("no expectation is held");
        return entry.token;
      }

      it("shows the deleted body once the instance is confirmed under the owner who deleted it", async () => {
        const token = fileExpectation();
        markChatOpenInstanceMatched(ADDRESS, token, CHAT.instanceId);
        holdOwnDeleteAndRetraction();
        const { container } = renderInSession();

        await waitFor(() => {
          expect(
            container.querySelector('[data-testid="deleted-node-body"]'),
          ).not.toBeNull();
        });
      });

      it("keeps the live surface while the instance is admitted but not confirmed", async () => {
        fileExpectation();
        holdOwnDeleteAndRetraction();
        const { container } = renderInSession();

        await waitFor(() => {
          expect(
            container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
          ).not.toBeNull();
        });
        expect(
          container.querySelector('[data-testid="deleted-node-body"]'),
        ).toBeNull();
      });
    });

    it("keeps the live surface of a chat on a revoked retraction of the same id's copy on another host, with no banner", async () => {
      testState.sessionHostId = "host-other";
      testState.chatRetractionByChatId.set(CHAT.id, {
        "host-other": "revoked",
      });
      seedCanvas([CHAT], CHAT.instanceId);
      holdRetraction("host-other", "revoked");
      const { container } = renderInSession();

      await waitFor(() => {
        expect(
          container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
        ).not.toBeNull();
      });
      expect(
        container.querySelector(`[data-testid="chat-dead-tile-${CHAT.id}"]`),
      ).toBeNull();
      expect(
        container.querySelector('[data-testid="deleted-node-body"]'),
      ).toBeNull();
    });

    it("shows the deleted body for a chat the session holds as absent, and the live surface again once it is dropped", async () => {
      testState.missingArtifactIds.add(CHAT.id);
      testState.sessionHostId = CHAT.hostId;
      seedCanvas([CHAT], CHAT.instanceId);
      holdAbsent(new Set([CHAT.id]));
      const { container } = renderInSession();

      await waitFor(() => {
        expect(
          container.querySelector('[data-testid="deleted-node-body"]'),
        ).not.toBeNull();
      });
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).toBeNull();

      holdAbsent(new Set());

      await waitFor(() => {
        expect(
          container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
        ).not.toBeNull();
      });
      expect(
        container.querySelector('[data-testid="deleted-node-body"]'),
      ).toBeNull();
    });
  });

  it("shows the deleted body for a chat bound to another host on a deleted retraction, under whole coverage", async () => {
    testState.sessionHostId = "host-other";
    testState.chatRetractionByChatId.set(CHAT.id, { [CHAT.hostId]: "deleted" });
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector('[data-testid="deleted-node-body"]'),
      ).not.toBeNull();
    });
  });

  it("shows the no-longer-shared banner for a chat bound to another host on a revoked retraction, under whole coverage", async () => {
    testState.sessionHostId = "host-other";
    testState.chatRetractionByChatId.set(CHAT.id, { [CHAT.hostId]: "revoked" });
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="chat-dead-tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });
  });

  describe("under whole coverage, when a chat is renamed", () => {
    beforeEach(() => {
      warmEpic("epic-1", []);
    });

    afterEach(() => {
      cleanup();
      coolAllEpics();
    });

    function record(title: string, revision: number) {
      return {
        chatId: "renamed-chat",
        ownerUserId: "user-a",
        originHostId: "host-1",
        title,
        isTitleEditedByUser: false,
        parentChatId: null,
        createdAt: 1,
        updatedAt: revision,
        archived: false,
        archivedAt: null,
        runSettingsSummary: "claude",
        revision,
        visibility: "private",
        origin: "own",
        docResident: false,
        evicted: false,
        ownerEpoch: 0,
        publicId: null,
        pendingMove: false,
      } as const;
    }

    it("does not re-render another tile's body", async () => {
      const commits: string[] = [];
      seedCanvas([SPEC], SPEC.instanceId);
      const handle = warmEpicHandle();
      act(() => {
        handle.store.getState().applyChatRecordDeltas([
          {
            kind: "upsert",
            epicId: "epic-1",
            record: record("Before", 1),
          },
        ]);
      });
      const { container } = render(
        <Profiler
          id="tile-body"
          onRender={(_id, phase) => {
            commits.push(phase);
          }}
        >
          <EpicSessionContext.Provider value={handle}>
            {groupView([SPEC], SPEC.instanceId, true)}
          </EpicSessionContext.Provider>
        </Profiler>,
      );
      await waitFor(() => {
        expect(
          container.querySelector(`[data-testid="tile-${SPEC.id}"]`),
        ).not.toBeNull();
      });
      const settled = commits.length;

      act(() => {
        handle.store.getState().applyChatRecordDeltas([
          {
            kind: "upsert",
            epicId: "epic-1",
            record: record("After", 2),
          },
        ]);
      });

      expect(handle.store.getState().chats.byId["renamed-chat"].title).toBe(
        "After",
      );
      expect(commits).toHaveLength(settled);
    });
  });

  it("does not substitute when the same-host chat still HAS a local record, even if also cloud-known", async () => {
    // liveArtifact !== null here (CHAT.id not in missingArtifactIds) - the
    // live tile renders normally, exactly today's behavior. Cloud-known
    // alone is never sufficient; it only matters once there is no local
    // record to explain the tile with.
    testState.sessionHostId = CHAT.hostId;
    testState.cloudKnownChatIds.add(CHAT.id);
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });
    expect(
      container.querySelector(`[data-testid="tile-${PUBLISHED_COPY_TILE_ID}"]`),
    ).toBeNull();
  });

  it("flips to the live surface once a local record appears (e.g. this identity adopts the chat)", async () => {
    // Unreachable owner is what puts this tab on the copy in the first place
    // now; the flip under test is still the record's arrival.
    testState.missingArtifactIds.add(CHAT.id);
    testState.sessionHostId = CHAT.hostId;
    testState.unreachableHostIds.add(CHAT.hostId);
    testState.cloudKnownChatIds.add(CHAT.id);
    seedCanvas([CHAT], CHAT.instanceId);
    const { container, rerender } = render(
      groupView([CHAT], CHAT.instanceId, true),
    );
    await waitFor(() => {
      expect(
        container.querySelector(
          `[data-testid="tile-${PUBLISHED_COPY_TILE_ID}"]`,
        ),
      ).not.toBeNull();
    });

    testState.missingArtifactIds.delete(CHAT.id);
    rerender(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });
    expect(
      container.querySelector(`[data-testid="tile-${PUBLISHED_COPY_TILE_ID}"]`),
    ).toBeNull();
  });
});

/**
 * OPEN-TAB RETRACTION (multi-host-chats record layer).
 *
 * A `host.chatRecords.subscribe` `remove` delta for a chat that is currently
 * open. The record table can only report that a row is gone; the delta's reason
 * is what picks between the two honest end states, and the two are NOT
 * interchangeable - one says the work no longer exists, the other says it does
 * and is not yours to read.
 *
 * Both arms are ABSENT-BY-DEFAULT: without a retraction these fixtures render
 * exactly what the tests above assert, which is what keeps this
 * additive.
 */
describe("<TabGroupView /> open-tab retraction from the record plane", () => {
  afterEach(() => {
    cleanup();
    testState.mounts.clear();
    testState.unmounts.clear();
    testState.missingArtifactIds.clear();
    testState.unreachableHostIds.clear();
    testState.fatalCloseCodeByChatId.clear();
    testState.cloudKnownChatIds.clear();
    testState.collaboratorChatHostById.clear();
    testState.cloudListState = "success";
    testState.chatRecordListAuthoritative = true;
    testState.chatRetractionByChatId.clear();
    testState.sessionHostId = null;
    testState.stableTileSurfaceHostEnabled = false;
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    tabCommandCoordinator.resetReconciliationForTesting();
    resetChatRemoteDeletionRegistryForTesting();
    resetTileSurfaceMembershipForTesting();
    resetTileSurfaceEnvironmentRegistryForTesting();
  });

  const PUBLISHED_COPY_TILE_ID = "published-chat:epic-1:user-1:chat-1";

  it("routes a DELETED retraction into the existing remote-deleted close flow", async () => {
    // The chat is cloud-known and its host is reachable - the exact shape
    // `computeIsRemoteDeleted` was narrowed to LEAVE ALONE, because a
    // record-less cloud-known chat is the steady state of a healthy migrated
    // one. A `deleted` delta is the positive evidence that was missing.
    //
    // Ablation: drop the `retractedAsDeleted` check from
    // `computeIsRemoteDeleted` and this renders the live tile forever - the
    // stale transcript of a chat the host has destroyed.
    testState.missingArtifactIds.add(CHAT.id);
    testState.sessionHostId = CHAT.hostId;
    // Positive deletion evidence must outrank both unresolved absence gates.
    testState.cloudListState = "pending";
    testState.chatRecordListAuthoritative = false;
    seedCanvas([CHAT], CHAT.instanceId);
    const { container, rerender } = render(
      groupView([CHAT], CHAT.instanceId, true),
    );
    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });

    testState.chatRetractionByChatId.set(CHAT.id, { [CHAT.hostId]: "deleted" });
    rerender(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector('[data-testid="deleted-node-body"]'),
      ).not.toBeNull();
    });
    // The deleted-node body is the SAME surface every other reap lands on,
    // Close action included - not a fourth bespoke end state.
    expect(
      container.querySelector('[data-testid="deleted-node-close"]'),
    ).not.toBeNull();
    expect(
      container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
    ).toBeNull();
    // Not the revoked banner: a deleted chat is not "no longer shared".
    expect(
      container.querySelector(`[data-testid="chat-dead-tile-${CHAT.id}"]`),
    ).toBeNull();
    // And the hosted surface has been told this body took the chat inline, so
    // nothing paints over it.
    expect(isChatRemoteDeleted(CHAT.instanceId)).toBe(true);
  });

  it("renders the no-longer-shared banner, alone, for a REVOKED retraction", async () => {
    // Ablation: remove the `isRetractedAsRevoked` branch and this falls through
    // to the published-copy substitution, which offers to clone a transcript
    // the server has just stopped serving this viewer.
    testState.missingArtifactIds.add(CHAT.id);
    testState.sessionHostId = CHAT.hostId;
    testState.cloudKnownChatIds.add(CHAT.id);
    seedCanvas([CHAT], CHAT.instanceId);
    const { container, rerender } = render(
      groupView([CHAT], CHAT.instanceId, true),
    );
    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });

    testState.chatRetractionByChatId.set(CHAT.id, { [CHAT.hostId]: "revoked" });
    rerender(groupView([CHAT], CHAT.instanceId, true));

    const banner = await waitFor(() => {
      const found = container.querySelector(
        `[data-testid="chat-dead-tile-${CHAT.id}"]`,
      );
      expect(found).not.toBeNull();
      return found;
    });
    expect(banner?.getAttribute("data-reason")).toBe("chat-no-longer-shared");
    // The live region: the banner appears mid-session with no focus move, so a
    // screen-reader user is told nothing about why the tile emptied unless the
    // sentence is announced.
    expect(banner?.getAttribute("role")).toBe("status");
    expect(banner?.textContent).toContain("no longer shared with you");
    // No transcript under it - there is no copy this viewer may read - and no
    // reap either: the chat still exists, it is simply not theirs.
    expect(
      container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
    ).toBeNull();
    expect(
      container.querySelector(`[data-testid="tile-${PUBLISHED_COPY_TILE_ID}"]`),
    ).toBeNull();
    expect(
      container.querySelector('[data-testid="deleted-node-body"]'),
    ).toBeNull();
    expect(isChatRemoteDeleted(CHAT.instanceId)).toBe(true);
  });

  it("outranks the unreachable-host banner - the reader's own machine is not the story", async () => {
    // Reachability normally outranks everything (a terminate is a fact from an
    // earlier moment; the host being down is the state right now). A revocation
    // is newer still AND about a different subject, so naming the host would
    // send the reader to inspect a machine that has nothing to do with it.
    testState.missingArtifactIds.add(CHAT.id);
    testState.sessionHostId = "host-B";
    testState.unreachableHostIds.add(CHAT.hostId);
    testState.chatRetractionByChatId.set(CHAT.id, { [CHAT.hostId]: "revoked" });
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    const banner = await waitFor(() => {
      const found = container.querySelector(
        `[data-testid="chat-dead-tile-${CHAT.id}"]`,
      );
      expect(found).not.toBeNull();
      return found;
    });
    expect(banner?.getAttribute("data-reason")).toBe("chat-no-longer-shared");
    expect(banner?.textContent).not.toContain("host-A");
  });

  it("changes nothing for a chat with no retraction", async () => {
    testState.missingArtifactIds.add(CHAT.id);
    testState.sessionHostId = CHAT.hostId;
    testState.cloudKnownChatIds.add(CHAT.id);
    // A retraction for a DIFFERENT chat must not reach this tab.
    testState.chatRetractionByChatId.set("chat-other", {
      [CHAT.hostId]: "deleted",
    });
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });
    expect(
      container.querySelector('[data-testid="deleted-node-body"]'),
    ).toBeNull();
    expect(
      container.querySelector(`[data-testid="chat-dead-tile-${CHAT.id}"]`),
    ).toBeNull();
  });

  it("changes nothing when the same chat ID is retracted on another host", async () => {
    testState.missingArtifactIds.add(CHAT.id);
    testState.sessionHostId = CHAT.hostId;
    testState.cloudKnownChatIds.add(CHAT.id);
    testState.chatRetractionByChatId.set(CHAT.id, { "host-B": "deleted" });
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });
    expect(
      container.querySelector('[data-testid="deleted-node-body"]'),
    ).toBeNull();
    expect(
      container.querySelector(`[data-testid="chat-dead-tile-${CHAT.id}"]`),
    ).toBeNull();
  });

  it("changes nothing when another owner's same-ID chat is retracted on the same host", async () => {
    const taggedTab = { ...CHAT, ownerUserId: "user-b" };
    testState.missingArtifactIds.add(CHAT.id);
    testState.sessionHostId = CHAT.hostId;
    testState.cloudKnownChatIds.add(CHAT.id);
    testState.chatRetractionByChatId.set(CHAT.id, {
      [CHAT.hostId]: { "user-a": "revoked" },
    });
    seedCanvas([taggedTab], taggedTab.instanceId);
    const { container } = render(
      groupView([taggedTab], taggedTab.instanceId, true),
    );

    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });
    expect(
      container.querySelector('[data-testid="deleted-node-body"]'),
    ).toBeNull();
    expect(
      container.querySelector(`[data-testid="chat-dead-tile-${CHAT.id}"]`),
    ).toBeNull();
  });
});

describe("<TabGroupView /> Reveal in Sidebar", () => {
  afterEach(() => {
    cleanup();
    testState.otherCloudRows.length = 0;
    testState.mounts.clear();
    testState.unmounts.clear();
    testState.missingArtifactIds.clear();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useFileTreeRevealStore.setState({ requestsByViewTabId: {} }, true);
    useSidebarNodeRevealStore.setState(
      { requestsByViewTabId: {}, visibleByViewTabId: {} },
      true,
    );
    useSurfaceHostSelectionStore.getState().resetForTests();
    useEpicLeftPanelStore.setState(
      useEpicLeftPanelStore.getInitialState(),
      true,
    );
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
    coolAllEpics();
  });

  /** File Tree is off in the shipped layout's rail. */
  function showFileTree(): void {
    useLayoutStore.setState({
      ...DEFAULT_LAYOUT_SNAPSHOT,
      overrides: { railFileTree: { shown: "shown" } },
    });
  }

  const WORKSPACE_FILE_TAB: WorkspaceFileRef = {
    id: "workspace-file:host-A:%2Frepo:src%2Flib%2Fa.ts",
    instanceId: "inst-file-1",
    type: WORKSPACE_FILE_TAB_KIND,
    name: "a.ts",
    hostId: "host-A",
    workspacePath: "/repo",
    filePath: "src/lib/a.ts",
  };

  const BROWSER_TAB: EpicCanvasTileRef = {
    id: "browser-session:sess-1:browser-tab-1",
    instanceId: "inst-browser-1",
    type: "browser-session",
    name: "Browser",
    hostId: "host-B",
    sessionId: "sess-1",
    tabId: "browser-tab-1",
    viewportPreset: "responsive",
  };

  it("writes a reveal request and switches to the Files panel for a workspace-file tab", () => {
    // The spec tab stays ACTIVE so it is the one mounted body - the
    // workspace-file tab's own tile renderer is heavy and must not mount
    // just to exercise its tab-strip context menu.
    showFileTree();
    const tabs = [SPEC, WORKSPACE_FILE_TAB];
    seedCanvas(tabs, SPEC.instanceId);
    render(groupView(tabs, SPEC.instanceId, true));

    fireEvent.contextMenu(
      screen.getByTestId(`tab-item-${WORKSPACE_FILE_TAB.instanceId}`),
    );
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Reveal in Sidebar" }),
    );

    // A reveal request carries the account-write lifetime it was made under,
    // so a request that outlives its account is not acted on.
    expect(
      useFileTreeRevealStore.getState().requestsByViewTabId[VIEW_TAB_ID],
    ).toEqual({
      hostId: "host-A",
      workspacePath: "/repo",
      filePath: "src/lib/a.ts",
      nonce: 1,
      lifetime: captureAccountWriteLifetime(),
    });
    expect(
      useEpicLeftPanelStore.getState().activePanelIdByTabId[VIEW_TAB_ID],
    ).toBe("file-tree");
  });

  it("reveals a workspace file by opening the column while the rail's File Tree is off", () => {
    const tabs = [SPEC, WORKSPACE_FILE_TAB];
    seedCanvas(tabs, SPEC.instanceId);
    useEpicLeftPanelStore.getState().setMainCollapsed(VIEW_TAB_ID, true);
    render(groupView(tabs, SPEC.instanceId, true));

    fireEvent.contextMenu(
      screen.getByTestId(`tab-item-${WORKSPACE_FILE_TAB.instanceId}`),
    );
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Reveal in Sidebar" }),
    );

    expect(
      useFileTreeRevealStore.getState().requestsByViewTabId[VIEW_TAB_ID]
        ?.filePath,
    ).toBe("src/lib/a.ts");
    // A File Tree the layout switched off is never made the active panel.
    expect(
      useEpicLeftPanelStore.getState().activePanelIdByTabId[VIEW_TAB_ID],
    ).not.toBe("file-tree");
    expect(useEpicLeftPanelStore.getState().isMainCollapsed(VIEW_TAB_ID)).toBe(
      false,
    );
  });

  it("writes a reveal request for an artifact tab and switches to its own panel", () => {
    const tabs = [SPEC, WORKSPACE_FILE_TAB];
    seedCanvas(tabs, SPEC.instanceId);
    render(groupView(tabs, SPEC.instanceId, true));

    fireEvent.contextMenu(screen.getByTestId(`tab-item-${SPEC.instanceId}`));
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Reveal in Sidebar" }),
    );

    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[VIEW_TAB_ID],
    ).toEqual({ nodeId: SPEC.id, nonce: 1, localChat: false });
    expect(
      useEpicLeftPanelStore.getState().activePanelIdByTabId[VIEW_TAB_ID],
    ).toBe("artifacts");
  });

  it("targets the browser row and panel for a browser tab, leaving the Open links on device as it was", () => {
    const tabs = [SPEC, BROWSER_TAB];
    seedCanvas(tabs, BROWSER_TAB.instanceId);
    render(groupView(tabs, BROWSER_TAB.instanceId, true));

    fireEvent.contextMenu(
      screen.getByTestId(`tab-item-${BROWSER_TAB.instanceId}`),
    );
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Reveal in Sidebar" }),
    );

    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[VIEW_TAB_ID],
    ).toEqual({ nodeId: BROWSER_TAB.id, nonce: 1, localChat: false });
    expect(useEpicLeftPanelStore.getState().getActivePanelId(VIEW_TAB_ID)).toBe(
      "browsers",
    );
    // The panel lists every device's browsers, so the row is listed whatever
    // the pin says, and the pin also picks where links open.
    expect(
      useSurfaceHostSelectionStore.getState().selections[
        tabSurfaceKey("browsers", VIEW_TAB_ID)
      ],
    ).toBeUndefined();
  });

  it("targets the simulator row in the Mobile simulators panel and writes no Browsers pin for a simulator tab", () => {
    const simulatorTab = makeSimulatorTileRef({
      hostId: "host-C",
      simulatorId: "udid-1",
      platform: "ios",
      name: "iPhone 16",
      instanceKey: null,
    });
    // The spec tab stays active so the simulator tile's renderer never mounts.
    const tabs = [SPEC, simulatorTab];
    seedCanvas(tabs, SPEC.instanceId);
    render(groupView(tabs, SPEC.instanceId, true));

    fireEvent.contextMenu(
      screen.getByTestId(`tab-item-${simulatorTab.instanceId}`),
    );
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Reveal in Sidebar" }),
    );

    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[VIEW_TAB_ID],
    ).toEqual({ nodeId: simulatorTab.id, nonce: 1, localChat: false });
    expect(useEpicLeftPanelStore.getState().getActivePanelId(VIEW_TAB_ID)).toBe(
      "simulators",
    );
    // The panel lists every device's sessions, so the tile's host is not
    // written over the pin that picks where links open.
    expect(
      useSurfaceHostSelectionStore.getState().selections[
        tabSurfaceKey("browsers", VIEW_TAB_ID)
      ],
    ).toBeUndefined();
  });

  it("reveals a bot's tab on its row in the task panel's Bots", () => {
    warmEpic("epic-1", [chatProjection(CHAT.id, { hostId: CHAT.hostId })]);
    const session = __getOpenEpicRegistryForTests().peek("epic-1");
    if (session === null) throw new Error("epic-1 is not warm");
    const tabs = [SPEC, CHAT];
    seedCanvas(tabs, SPEC.instanceId);
    render(
      <EpicSessionContext.Provider value={session}>
        {groupView(tabs, SPEC.instanceId, true)}
      </EpicSessionContext.Provider>,
    );

    fireEvent.contextMenu(screen.getByTestId(`tab-item-${CHAT.instanceId}`));
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Reveal in Sidebar" }),
    );

    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[VIEW_TAB_ID],
    ).toEqual({
      nodeId: CHAT.id,
      nonce: 1,
      localChat: true,
    });
    expect(useEpicLeftPanelStore.getState().getActivePanelId(VIEW_TAB_ID)).toBe(
      "bots",
    );
  });

  function renderTabMenu(
    chats: ReadonlyArray<ChatProjection>,
    tab: EpicCanvasTileRef,
  ): void {
    warmEpic("epic-1", chats);
    const session = __getOpenEpicRegistryForTests().peek("epic-1");
    if (session === null) throw new Error("epic-1 is not warm");
    const tabs = [SPEC, tab];
    seedCanvas(tabs, SPEC.instanceId);
    render(
      <EpicSessionContext.Provider value={session}>
        {groupView(tabs, SPEC.instanceId, true)}
      </EpicSessionContext.Provider>,
    );
    fireEvent.contextMenu(screen.getByTestId(`tab-item-${tab.instanceId}`));
  }

  function renderArchivedChatTab(): void {
    renderTabMenu(
      [chatProjection(CHAT.id, { archivedAt: 1_700_000_000 })],
      CHAT,
    );
  }

  function revealItem(): HTMLElement | null {
    return screen.queryByRole("menuitem", { name: "Reveal in Sidebar" });
  }

  const BOT = chatProjection("bot-of-tab", {
    chatKind: "bot",
    hostId: CHAT.hostId,
  });

  it("offers no Reveal in Sidebar for a worker's tab", () => {
    renderTabMenu(
      [BOT, chatProjection(CHAT.id, { chatKind: "agent", parentId: BOT.id })],
      CHAT,
    );

    expect(revealItem()).toBeNull();
  });

  it("offers no Reveal in Sidebar for an archived chat's tab on desktop", () => {
    renderArchivedChatTab();

    expect(revealItem()).toBeNull();
  });

  it("reveals a thread's tab on its row in Bots", () => {
    renderTabMenu(
      [
        BOT,
        chatProjection(CHAT.id, {
          chatKind: "thread",
          threadOf: BOT.id,
          hostId: CHAT.hostId,
          userId: "user-1",
        }),
      ],
      CHAT,
    );

    fireEvent.click(
      screen.getByRole("menuitem", { name: "Reveal in Sidebar" }),
    );

    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[VIEW_TAB_ID],
    ).toEqual({
      nodeId: CHAT.id,
      nonce: 1,
      localChat: true,
    });
    expect(useEpicLeftPanelStore.getState().getActivePanelId(VIEW_TAB_ID)).toBe(
      "bots",
    );
  });

  it("offers no Reveal in Sidebar for an archived chat's tab on a phone", () => {
    const realMatchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string): MediaQueryList =>
        Object.defineProperty(realMatchMedia(query), "matches", {
          configurable: true,
          value: true,
        }),
    );
    try {
      renderArchivedChatTab();

      expect(
        screen.queryByRole("menuitem", { name: "Reveal in Sidebar" }),
      ).toBeNull();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("offers no Reveal in Sidebar for a teammate's published tab whose chat id is a local archived chat's", () => {
    renderTabMenu(
      [chatProjection(CHAT.id, { archivedAt: 1_700_000_000 })],
      makePublishedChatTileRef({
        taskId: "epic-1",
        chatId: CHAT.id,
        ownerUserId: "teammate-user",
        ownerHostId: "host-B",
        name: "Teammate's chat",
        hostId: "host-A",
      }),
    );

    expect(revealItem()).toBeNull();
  });

  it("offers no Reveal in Sidebar for a teammate's published tab whose chat id is a live local bot's", () => {
    renderTabMenu(
      [chatProjection(CHAT.id, { chatKind: "bot", userId: "user-1" })],
      makePublishedChatTileRef({
        taskId: "epic-1",
        chatId: CHAT.id,
        ownerUserId: "teammate-user",
        ownerHostId: "host-B",
        name: "Teammate's chat",
        hostId: "host-A",
      }),
    );

    expect(revealItem()).toBeNull();
  });

  it.each([
    ["a thread with an empty title", {}],
    [
      "an untitled thread that branched from a message",
      { anchorMessageId: "message-1" },
    ],
  ])("offers Reveal in Sidebar for %s", (_name, extra) => {
    renderTabMenu(
      [
        BOT,
        chatProjection(CHAT.id, {
          chatKind: "thread",
          threadOf: BOT.id,
          title: "",
          hostId: CHAT.hostId,
          userId: "user-1",
          ...extra,
        }),
      ],
      CHAT,
    );

    expect(revealItem()).not.toBeNull();
  });

  it("offers no Reveal in Sidebar for a thread whose bot the host is still moving", () => {
    renderTabMenu(
      [
        chatProjection(BOT.id, { chatKind: "bot", pendingMove: true }),
        chatProjection(CHAT.id, {
          chatKind: "thread",
          threadOf: BOT.id,
          userId: "user-1",
        }),
      ],
      CHAT,
    );

    expect(revealItem()).toBeNull();
  });

  describe("for a set-aside thread", () => {
    function renderSetAsideThread(): void {
      warmEpic("epic-1", [
        BOT,
        chatProjection(CHAT.id, {
          chatKind: "thread",
          threadOf: BOT.id,
          userId: "user-1",
          hostId: CHAT.hostId,
        }),
      ]);
      const session = __getOpenEpicRegistryForTests().peek("epic-1");
      if (session === null) throw new Error("epic-1 is not warm");
      handleHostIds.set(session, CHAT.hostId);
      session.store.setState({
        chatMigration: {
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
            setAsideChatIds: [{ ownerUserId: "user-1", chatId: CHAT.id }],
            counts: { labelled: 0, unchecked: 0, setAside: 1, waiting: 0 },
          },
          lastFinished: null,
        },
      });
      const tabs = [SPEC, CHAT];
      seedCanvas(tabs, SPEC.instanceId);
      render(
        <EpicSessionContext.Provider value={session}>
          {groupView(tabs, SPEC.instanceId, true)}
        </EpicSessionContext.Provider>,
      );
      fireEvent.contextMenu(screen.getByTestId(`tab-item-${CHAT.instanceId}`));
    }

    it("offers no Reveal in Sidebar on desktop", () => {
      renderSetAsideThread();

      expect(revealItem()).toBeNull();
    });

    it("offers none on a phone either", () => {
      const realMatchMedia = window.matchMedia.bind(window);
      vi.spyOn(window, "matchMedia").mockImplementation(
        (query: string): MediaQueryList =>
          Object.defineProperty(realMatchMedia(query), "matches", {
            configurable: true,
            value: true,
          }),
      );
      try {
        renderSetAsideThread();

        expect(revealItem()).toBeNull();
      } finally {
        vi.restoreAllMocks();
      }
    });
  });

  describe("thread tabs", () => {
    it.each([
      { whose: "the person's own thread", userId: "user-1" },
      { whose: "a thread someone else started", userId: "teammate-user" },
    ])("offers Reveal in Sidebar for $whose on desktop", ({ userId }) => {
      renderTabMenu(
        [
          BOT,
          chatProjection(CHAT.id, {
            chatKind: "thread",
            threadOf: BOT.id,
            hostId: CHAT.hostId,
            userId,
          }),
        ],
        CHAT,
      );

      expect(revealItem()).not.toBeNull();
    });

    it("offers Reveal in Sidebar for my thread tile, and not for another owner's live chat tile sharing its id on another host", () => {
      const localChats = [
        chatProjection(BOT.id, {
          chatKind: "bot",
          hostId: "host-A",
          userId: "user-1",
        }),
        chatProjection(CHAT.id, {
          chatKind: "thread",
          threadOf: BOT.id,
          hostId: "host-A",
          userId: "user-1",
        }),
      ];

      renderTabMenu(localChats, {
        ...CHAT,
        instanceId: "inst-other-owner-live",
        name: "Other owner thread",
        hostId: "host-B",
        ownerUserId: "teammate-user",
      });
      expect(revealItem()).toBeNull();

      cleanup();
      coolAllEpics();

      renderTabMenu(localChats, {
        ...CHAT,
        instanceId: "inst-my-live",
        name: "My thread",
        hostId: "host-A",
        ownerUserId: "user-1",
      });
      expect(revealItem()).not.toBeNull();
    });

    it("offers Reveal in Sidebar for a thread on a phone, whose drawer lists Bots", () => {
      const realMatchMedia = window.matchMedia.bind(window);
      vi.spyOn(window, "matchMedia").mockImplementation(
        (query: string): MediaQueryList =>
          Object.defineProperty(realMatchMedia(query), "matches", {
            configurable: true,
            value: true,
          }),
      );
      try {
        renderTabMenu(
          [
            BOT,
            chatProjection(CHAT.id, {
              chatKind: "thread",
              threadOf: BOT.id,
              hostId: CHAT.hostId,
              userId: "user-1",
            }),
          ],
          CHAT,
        );

        expect(revealItem()).not.toBeNull();
      } finally {
        vi.restoreAllMocks();
      }
    });
  });

  it("still reveals a bot's tab on its row when a stored layout hides Bots, since Bots is always shown", () => {
    useLayoutStore.setState({
      ...DEFAULT_LAYOUT_SNAPSHOT,
      overrides: { railBots: { shown: "hidden" } },
    });

    renderTabMenu(
      [chatProjection(CHAT.id, { chatKind: "bot", hostId: CHAT.hostId })],
      CHAT,
    );
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Reveal in Sidebar" }),
    );

    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[VIEW_TAB_ID],
    ).toEqual({
      nodeId: CHAT.id,
      nonce: 1,
      localChat: true,
    });
    expect(useEpicLeftPanelStore.getState().getActivePanelId(VIEW_TAB_ID)).toBe(
      "bots",
    );
  });

  it("reveals the bot's own row while the task lists a teammate's chat with its id", () => {
    testState.otherCloudRows.push(
      cloudRow(CHAT.id, "teammate-user", "host-B", false),
    );
    renderTabMenu(
      [
        chatProjection(CHAT.id, {
          chatKind: "bot",
          hostId: CHAT.hostId,
          userId: "user-1",
        }),
      ],
      CHAT,
    );

    fireEvent.click(
      screen.getByRole("menuitem", { name: "Reveal in Sidebar" }),
    );

    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[VIEW_TAB_ID],
    ).toEqual({
      nodeId: CHAT.id,
      nonce: 1,
      localChat: true,
    });
  });

  it("offers no Reveal in Sidebar for a chat tab whose chat the task does not hold", () => {
    renderTabMenu([chatProjection("chat-other", {})], CHAT);

    expect(revealItem()).toBeNull();
  });

  it("targets a host-bound terminal row", () => {
    const tabs = [SPEC, TERMINAL];
    seedCanvas(tabs, SPEC.instanceId);
    render(groupView(tabs, SPEC.instanceId, true));

    fireEvent.contextMenu(
      screen.getByTestId(`tab-item-${TERMINAL.instanceId}`),
    );
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Reveal in Sidebar" }),
    );

    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[VIEW_TAB_ID],
    ).toEqual({
      nodeId: epicTerminalUiIdentityKey(
        "session",
        TERMINAL.hostId,
        TERMINAL.id,
      ),
      nonce: 1,
      localChat: false,
    });
    expect(useEpicLeftPanelStore.getState().getActivePanelId(VIEW_TAB_ID)).toBe(
      "terminals",
    );
  });
});

function closedWith(
  code: string,
  hostCanonical: { readonly major: number; readonly minor: number } | null,
): FatalErrorDetails {
  return {
    code,
    reason: code,
    incompatibleMethods: [
      {
        method: "chat.subscribe",
        clientCanonical: { major: 1, minor: 49 },
        hostCanonical,
        blocking: hostCanonical === null ? "host-missing-method" : "no-bridge",
      },
    ],
    upgradeGuidance: null,
  };
}

// The witness is a stub, and `testState.ownerPoolState` states the chat's host.
// The hooks, the routing decision and the substitution all run for real.
class FakeServingWitness implements RetainingChatServingWitness {
  private serving: ChatServing | null = null;
  private readonly listeners = new Set<() => void>();

  set(serving: ChatServing | null): void {
    this.serving = serving;
    for (const listener of this.listeners) listener();
  }

  servingFor(_chat: ChatServingKey): ChatServing | null {
    return this.serving;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  retain(_chat: ChatServingKey): () => void {
    return () => undefined;
  }

  reopen(_chat: ChatServingKey): void {}
}

describe("<TabGroupView /> published-copy fallback follows where the chat is read", () => {
  const PUBLISHED_COPY_TILE_ID = "published-chat:epic-1:user-1:chat-1";
  let witness: FakeServingWitness;

  function witnessedGroupView(): ReactNode {
    return (
      <ChatServingWitnessContext.Provider value={witness}>
        {groupView([CHAT], CHAT.instanceId, true)}
      </ChatServingWitnessContext.Provider>
    );
  }

  function signInAsClickedOwner(): void {
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "clicked-owner",
        userName: "Clicked owner",
        email: "clicked-owner@example.test",
      },
      contextMetadata: {
        userId: "clicked-owner",
        username: "Clicked owner",
      },
    });
    onTestFinished(() => useAuthStore.getState().setSignedOut());
  }

  beforeEach(() => {
    witness = new FakeServingWitness();
    testState.poolConfigured = true;
    testState.directoryEntries.set(
      CHAT.hostId,
      remoteEntry(CHAT.hostId, sandboxFacts("team-1")),
    );
    testState.sessionHostId = "host-B";
  });

  afterEach(() => {
    cleanup();
    testState.mounts.clear();
    testState.unmounts.clear();
    testState.unreachableHostIds.clear();
    testState.fatalCloseCodeByChatId.clear();
    testState.directoryEntries.clear();
    testState.poolConfigured = false;
    testState.useActualChatSessionRegistry = false;
    testState.ownerPoolState = null;
    testState.projectedOwnerUserId = "user-1";
    testState.tileSessionAddresses.clear();
    testState.sessionHostId = null;
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    tabCommandCoordinator.resetReconciliationForTesting();
    resetChatRemoteDeletionRegistryForTesting();
    resetTileSurfaceMembershipForTesting();
    resetTileSurfaceEnvironmentRegistryForTesting();
    resetHostOlderThanDataRefusalsForTests();
  });

  it.each([
    "automatic recovery",
    "a failed factory",
    "a failed probe",
    "a wake retry on an unknown build",
  ] as const)(
    "retains the offscreen owner's refusal until fresh proof with %s",
    async (recovery) => {
      const taggedChat: EpicCanvasTileRef = {
        ...CHAT,
        ownerUserId: "clicked-owner",
      };
      const copyId = "published-chat:epic-1:clicked-owner:chat-1";
      const unknownBuild = recovery === "a wake retry on an unknown build";
      const initialEntry = {
        ...remoteEntry(CHAT.hostId, sandboxFacts("team-1")),
        version: unknownBuild ? null : "2.0.0",
      };
      testState.poolConfigured = true;
      testState.projectedOwnerUserId = "clicked-owner";
      testState.ownerPoolState = "ready";
      testState.useActualChatSessionRegistry = true;
      testState.tileSessionAddresses.set(taggedChat.instanceId, CHAT.id);
      testState.directoryEntries.set(CHAT.hostId, initialEntry);
      witness.set({
        ownerHostId: CHAT.hostId,
        state: "live",
        catchingUp: null,
      });
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "clicked-owner",
          userName: "Clicked owner",
          email: "clicked-owner@example.test",
        },
        contextMetadata: {
          userId: "clicked-owner",
          username: "Clicked owner",
        },
      });
      onTestFinished(() => useAuthStore.getState().setSignedOut());
      const beforeCreateStream = vi.fn();
      const owner = createChatHandle({
        instanceId: null,
        servingHostId: CHAT.hostId,
        scopeKey: "clicked-owner:owner-chat\u0000no-expectation",
        expectedOwnerUserId: "clicked-owner",
        beforeCreateStream,
      });
      const baseSnapshot = clickedOwnerPoolSnapshot();
      const initialSnapshot: WindowedChatSnapshot = {
        ...baseSnapshot,
        snapshot: {
          ...baseSnapshot.snapshot,
          access: { ...baseSnapshot.snapshot.access, canAct: true },
        },
      };
      const taggedView = () => (
        <ChatServingWitnessContext.Provider value={witness}>
          {groupView([taggedChat], taggedChat.instanceId, true)}
        </ChatServingWitnessContext.Provider>
      );
      act(() => {
        owner.callbacks.onConnectionStatus("open", null, null, null);
        owner.callbacks.onWindowedSnapshot(initialSnapshot);
      });
      seedCanvas([taggedChat], taggedChat.instanceId);
      const firstMount = render(taggedView());
      await waitFor(() => {
        expect(testState.renderedTileRefs.get(CHAT.id)).toMatchObject({
          type: "chat",
          instanceId: taggedChat.instanceId,
        });
      });

      const content = {
        type: "doc" as const,
        content: [
          {
            type: "paragraph" as const,
            content: [{ type: "text" as const, text: "Unacknowledged send" }],
          },
        ],
      };
      act(() => {
        owner.handle.store.getState().sendMessage({
          content: sendable(content),
          sender: { type: "user", userId: "clicked-owner" },
          settings: {
            ultracode: false,
            harnessId: "claude",
            model: "claude-live",
            permissionMode: "full_access",
            reasoningEffort: "low",
            serviceTier: null,
            agentMode: "regular",
            profileId: null,
          },
          attachments: [],
          deliveryPolicy: "auto",
          restore: { content, browserAnnotations: [] },
        });
      });
      const sent = owner.sent.filter((frame) => frame.kind === "send");
      expect(sent).toHaveLength(1);
      const sentFrame = sent.at(0);
      if (sentFrame === undefined) throw new Error("expected a user send");

      firstMount.unmount();
      const registry = __getChatSessionRegistryForTests();
      act(() => {
        registry.releaseHandle("epic-1", CHAT.id, CHAT.hostId, owner.handle);
      });
      expect(registry.peek("epic-1", CHAT.id, CHAT.hostId)).toBe(owner.handle);

      const fatalClose: FatalErrorDetails = {
        code: HOST_OLDER_THAN_DATA_FATAL_CODE,
        reason: "The host is older than the data",
        incompatibleMethods: null,
        upgradeGuidance: null,
      };
      act(() => {
        owner.callbacks.onConnectionStatus(
          "closed",
          { kind: "fatalError", signInVerdict: null, details: fatalClose },
          null,
          null,
        );
      });
      const refusesInitialBuild = () =>
        hostRefusesEpicStore({
          hostId: CHAT.hostId,
          epicId: "epic-1",
          hostVersion: initialEntry.version,
        });
      expect(refusesInitialBuild()).toBe(true);
      expect(owner.handle.store.getState().snapshotLoaded).toBe(true);
      expect(owner.handle.store.getState().pendingUserMessages).toHaveLength(1);
      expect(owner.sent.filter((frame) => frame.kind === "send")).toHaveLength(
        1,
      );
      const retainedClose = owner.handle.store.getState().fatalClose;
      expect(retainedClose?.code).toBe(HOST_OLDER_THAN_DATA_FATAL_CODE);
      const currentSnapshot = ownerRetrySnapshot(sentFrame);

      if (unknownBuild) {
        seedCanvas([taggedChat], taggedChat.instanceId);
        const blocked = render(taggedView());
        expect(blocked.getByTestId(`tile-${copyId}`)).toBeTruthy();
        expect(refusesInitialBuild()).toBe(true);
        blocked.unmount();

        act(() => {
          retryClosedChatSessions([owner.handle], "wake-resume");
        });
        expect(owner.streamCreations()).toBe(2);
        const reopened = owner.callbacksAt(1);
        act(() => {
          reopened.onConnectionStatus("open", null, null, null);
          owner.callbacks.onWindowedSnapshot(currentSnapshot);
        });
        expect(refusesInitialBuild()).toBe(true);
        expect(owner.handle.store.getState().pendingUserMessages).toHaveLength(
          1,
        );

        const pendingTail: WindowedChatSnapshot = {
          ...currentSnapshot,
          snapshot: {
            ...currentSnapshot.snapshot,
            indexRevision: 2,
            tail: { fromOrdinal: 2, messages: [], events: [] },
          },
        };
        act(() => reopened.onWindowedSnapshot(pendingTail));
        const request = owner.rangeRequests.at(-1);
        if (request === undefined) {
          throw new Error("expected an owner range read");
        }
        expect(request).toMatchObject({ epoch: 2, fromOrdinal: 0 });
        act(() => {
          reopened.onWindowedSnapshot({
            ...pendingTail,
            snapshot: {
              ...pendingTail.snapshot,
              indexRevision: 1,
              queue: { status: "paused", items: [] },
            },
          });
        });
        const waiting = owner.handle.store.getState();
        expect(waiting.transcriptWindow.indexRevision).toBe(2);
        expect(waiting.transcriptBaselineEpoch).not.toBe(
          waiting.connectionEpoch,
        );
        expect(refusesInitialBuild()).toBe(true);
        expect(waiting.pendingUserMessages).toHaveLength(1);

        const { entries } = clickedOwnerPoolSkeleton(currentSnapshot).chunk;
        const rowIds = entries.map((entry) => entry.rowId);
        act(() => {
          reopened.onRange({
            kind: "range",
            hasBinaryPayload: false,
            epicId: currentSnapshot.epicId,
            chatId: currentSnapshot.chatId,
            range: {
              requestId: request.requestId,
              epoch: request.epoch,
              fromOrdinal: request.fromOrdinal,
              rowIds,
              messages: currentSnapshot.snapshot.tail.messages,
              events: [],
              rowContext: {},
              reachedStart: true,
              reachedEnd: true,
            },
          });
        });
        const hydrated = owner.handle.store.getState();
        expect(hydrated.transcriptBaselineEpoch).toBe(hydrated.connectionEpoch);
        expect(hydrated.queue.status).toBe("paused");
        expect(hydrated.pendingUserMessages).toHaveLength(0);
        expect(refusesInitialBuild()).toBe(false);

        seedCanvas([taggedChat], taggedChat.instanceId);
        const live = render(taggedView());
        expect(live.getByTestId(`tile-${CHAT.id}`)).toBeTruthy();
        expect(live.queryByTestId(`tile-${copyId}`)).toBeNull();
        expect(owner.streamCreations()).toBe(2);
        expect(
          owner.sent.filter((frame) => frame.kind === "send"),
        ).toHaveLength(1);
        return;
      }

      const upgradedEntry = { ...initialEntry, version: "2.1.0" };
      seedCanvas([taggedChat], taggedChat.instanceId);
      const remount = render(taggedView());
      expect(remount.getByTestId(`tile-${copyId}`)).toBeTruthy();
      expect(registry.peek("epic-1", CHAT.id, CHAT.hostId)).toBe(owner.handle);
      expect(
        remount.queryByRole("button", { name: "Retry loading chat" }),
      ).toBeNull();
      testState.directoryEntries.set(CHAT.hostId, upgradedEntry);
      for (const ownerState of ["holding", "connecting"] as const) {
        testState.ownerPoolState = ownerState;
        remount.rerender(taggedView());
        expect(remount.getByTestId(`tile-${copyId}`)).toBeTruthy();
        expect(beforeCreateStream).toHaveBeenCalledTimes(1);
        expect(
          remount.queryByRole("button", { name: "Retry loading chat" }),
        ).toBeNull();
      }
      if (recovery === "a failed factory") {
        beforeCreateStream.mockImplementationOnce(() => {
          throw new Error("owner stream failed to open");
        });
      }
      testState.ownerPoolState = "ready";
      remount.rerender(taggedView());
      if (recovery === "a failed factory") {
        await waitFor(() =>
          expect(beforeCreateStream).toHaveBeenCalledTimes(2),
        );
        expect(owner.streamCreations()).toBe(1);
        expect(owner.handle.store.getState().fatalClose).toBe(retainedClose);
        expect(
          remount.container.querySelector(`[data-testid="tile-${copyId}"]`),
        ).not.toBeNull();
        fireEvent.click(
          remount.getByRole("button", { name: "Retry loading chat" }),
        );
        expect(beforeCreateStream).toHaveBeenCalledTimes(3);
        expect(
          remount.queryByRole("button", { name: "Retry loading chat" }),
        ).toBeNull();
      }
      await waitFor(() => {
        expect(owner.streamCreations()).toBe(2);
      });
      expect(
        hostRefusesEpicStore({
          hostId: CHAT.hostId,
          epicId: "epic-1",
          hostVersion: "2.1.0",
        }),
      ).toBe(false);
      await waitFor(() => {
        expect(
          remount.container.querySelector(`[data-testid="tile-${copyId}"]`),
        ).not.toBeNull();
        expect(testState.renderedTileRefs.get(copyId)).toMatchObject({
          type: "published-chat",
          ownerUserId: "clicked-owner",
        });
      });
      expect(owner.handle.store.getState().snapshotLoaded).toBe(true);
      expect(
        owner.handle.store
          .getState()
          .messages.map((message) => message.messageId),
      ).toContain("loaded-pool-message");
      expect(owner.handle.store.getState().messages).toHaveLength(1);
      expect(owner.handle.store.getState().pendingUserMessages).toHaveLength(1);
      expect(owner.sent.filter((frame) => frame.kind === "send")).toHaveLength(
        1,
      );

      if (recovery === "a failed probe") {
        act(() => {
          owner.callbacksAt(1).onConnectionStatus(
            "closed",
            {
              kind: "fatalError",
              signInVerdict: null,
              details: {
                ...fatalClose,
                code: "CHAT_INDEX_UNAVAILABLE",
                reason: "The chat index is unavailable",
              },
            },
            null,
            null,
          );
        });
        expect(owner.handle.store.getState().fatalClose?.code).toBe(
          "CHAT_INDEX_UNAVAILABLE",
        );
        expect(
          remount.container.querySelector(`[data-testid="tile-${copyId}"]`),
        ).not.toBeNull();
        testState.directoryEntries.set(CHAT.hostId, initialEntry);
        remount.rerender(taggedView());
        expect(
          remount.queryByRole("button", { name: "Retry loading chat" }),
        ).toBeNull();
        testState.directoryEntries.set(CHAT.hostId, upgradedEntry);
      }
      for (const ownerState of ["holding", "connecting"] as const) {
        testState.ownerPoolState = ownerState;
        remount.rerender(taggedView());
        expect(remount.getByTestId(`tile-${copyId}`)).toBeTruthy();
        expect(owner.streamCreations()).toBe(2);
        expect(
          remount.queryByRole("button", { name: "Retry loading chat" }),
        ).toBeNull();
      }
      testState.ownerPoolState = "ready";
      remount.rerender(taggedView());
      expect(remount.getByTestId(`tile-${copyId}`)).toBeTruthy();
      remount.unmount();
      seedCanvas([taggedChat], taggedChat.instanceId);
      const proofRemount = render(taggedView());
      expect(registry.peek("epic-1", CHAT.id, CHAT.hostId)).toBe(owner.handle);
      await waitFor(() => {
        expect(
          proofRemount.container.querySelector(
            `[data-testid="tile-${copyId}"]`,
          ),
        ).not.toBeNull();
      });
      expect(owner.streamCreations()).toBe(2);
      expect(beforeCreateStream).toHaveBeenCalledTimes(
        recovery === "a failed factory" ? 3 : 2,
      );
      expect(owner.sent.filter((frame) => frame.kind === "send")).toHaveLength(
        1,
      );

      let proofStream = owner.callbacksAt(1);
      if (recovery === "a failed probe") {
        const retry = proofRemount.getByRole("button", {
          name: "Retry loading chat",
        });
        testState.ownerPoolState = "connecting";
        fireEvent.click(retry);
        expect(owner.streamCreations()).toBe(2);
        testState.ownerPoolState = "ready";
        fireEvent.click(retry);
        expect(owner.streamCreations()).toBe(3);
        expect(proofRemount.getByTestId(`tile-${copyId}`)).toBeTruthy();
        const waiting = owner.handle.store.getState();
        expect(waiting.transcriptBaselineEpoch).not.toBe(
          waiting.connectionEpoch,
        );
        expect(waiting.pendingUserMessages).toHaveLength(1);
        expect(
          proofRemount.queryByRole("button", { name: "Retry loading chat" }),
        ).toBeNull();
        proofStream = owner.callbacksAt(2);
      }
      act(() => {
        proofStream.onConnectionStatus("open", null, null, null);
        proofStream.onWindowedSnapshot(currentSnapshot);
      });
      await waitFor(() => {
        expect(testState.renderedTileRefs.get(CHAT.id)).toMatchObject({
          type: "chat",
          instanceId: taggedChat.instanceId,
        });
      });
      expect(
        proofRemount.container.querySelector(`[data-testid="tile-${copyId}"]`),
      ).toBeNull();
      const proven = owner.handle.store.getState();
      expect(proven.transcriptBaselineEpoch).toBe(proven.connectionEpoch);
      expect(proven.pendingUserMessages).toHaveLength(0);
      expect(owner.sent.filter((frame) => frame.kind === "send")).toHaveLength(
        1,
      );
    },
  );

  it.each([
    ["a tab with its owner on record, which reads the copy itself", "user-1"],
    ["a tab with no owner on record, which stays on its host", undefined],
  ])(
    "keeps the tile mounted while the chat's host is away: %s",
    async (_name, ownerUserId) => {
      const tab: EpicCanvasTileRef = {
        ...CHAT,
        ...(ownerUserId === undefined ? {} : { ownerUserId }),
      };
      testState.ownerPoolState = "offline";
      testState.unreachableHostIds.add(CHAT.hostId);
      seedCanvas([tab], tab.instanceId);
      const { container } = render(
        <ChatServingWitnessContext.Provider value={witness}>
          {groupView([tab], tab.instanceId, true)}
        </ChatServingWitnessContext.Provider>,
      );

      await waitFor(() => {
        expect(
          container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
        ).not.toBeNull();
      });
      expect(
        container.querySelector(
          `[data-testid="tile-${PUBLISHED_COPY_TILE_ID}"]`,
        ),
      ).toBeNull();
      expect(
        container.querySelector(`[data-testid="chat-dead-tile-${CHAT.id}"]`),
      ).toBeNull();
    },
  );

  it("keeps the pool's copy after the chat's host comes back, until the owner's stream has a snapshot", async () => {
    const taggedChat: EpicCanvasTileRef = {
      ...CHAT,
      ownerUserId: "clicked-owner",
    };
    const taggedView = () => (
      <ChatServingWitnessContext.Provider value={witness}>
        {groupView([taggedChat], taggedChat.instanceId, true)}
      </ChatServingWitnessContext.Provider>
    );
    testState.ownerPoolState = "offline";
    witness.set({
      ownerHostId: CHAT.hostId,
      state: "catching-up",
      catchingUp: "indexing",
    });
    testState.projectedOwnerUserId = "clicked-owner";
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "clicked-owner",
        userName: "Clicked owner",
        email: "clicked-owner@example.test",
      },
      contextMetadata: {
        userId: "clicked-owner",
        username: "Clicked owner",
      },
    });
    const clickedOwnerCopyTileId = "published-chat:epic-1:clicked-owner:chat-1";
    testState.useActualChatSessionRegistry = true;
    const poolSession = createIndexUnavailableChatHandle(
      taggedChat.instanceId,
      "clicked-owner",
    );
    const indexUnavailableReason: Parameters<
      ChatStreamCallbacks["onConnectionStatus"]
    >[1] = {
      kind: "fatalError",
      signInVerdict: null,
      details: {
        code: "CHAT_INDEX_UNAVAILABLE",
        reason: "CHAT_INDEX_UNAVAILABLE: chat index is unavailable.",
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    };
    poolSession.callbacks.onConnectionStatus(
      "closed",
      indexUnavailableReason,
      null,
      null,
    );
    expect(poolSession.handle.store.getState().poolCopyRefusal).not.toBeNull();
    seedCanvas([taggedChat], taggedChat.instanceId);
    const { container, rerender } = render(taggedView());

    await waitFor(() => {
      expect(
        container.querySelector(
          `[data-testid="tile-${clickedOwnerCopyTileId}"]`,
        ),
      ).not.toBeNull();
    });
    const banner = container.querySelector(
      `[data-testid="chat-catching-up-${CHAT.id}"]`,
    );
    expect(banner).not.toBeNull();
    expect(banner?.getAttribute("data-reason")).toBe("indexing");
    // Not an absence: no "gone from this host" banner rides with it.
    expect(
      container.querySelector(`[data-testid="chat-dead-tile-${CHAT.id}"]`),
    ).toBeNull();

    act(() => {
      witness.set({
        ownerHostId: CHAT.hostId,
        state: "live",
        catchingUp: null,
      });
    });
    testState.ownerPoolState = "ready";
    rerender(taggedView());

    await waitFor(() => {
      expect(
        container.querySelector(
          `[data-testid="tile-${clickedOwnerCopyTileId}"]`,
        ),
      ).not.toBeNull();
    });
    expect(
      container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
    ).toBeNull();
    expect(
      container.querySelector(`[data-testid="chat-dead-tile-${CHAT.id}"]`),
    ).toBeNull();
  });

  it("never reads the pool for a tab with no owner on record, though its host is away and a refused pool session is held", async () => {
    signInAsClickedOwner();
    testState.projectedOwnerUserId = "clicked-owner";
    testState.useActualChatSessionRegistry = true;
    testState.ownerPoolState = "offline";
    const poolSession = createIndexUnavailableChatHandle(null, null);
    poolSession.callbacks.onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        signInVerdict: null,
        details: closedWith("CHAT_INDEX_UNAVAILABLE", null),
      },
      null,
      null,
    );
    expect(poolSession.handle.store.getState().poolCopyRefusal).not.toBeNull();
    seedCanvas([CHAT], CHAT.instanceId);
    const { container } = render(witnessedGroupView());

    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });
    expect(
      container.querySelectorAll('[data-testid^="tile-published-chat:"]'),
    ).toHaveLength(0);
  });

  it("reads the pool's copy once a running host dropped the chat, and gives the tile back once the chat is open on that host again", async () => {
    const taggedChat: EpicCanvasTileRef = {
      ...CHAT,
      ownerUserId: "clicked-owner",
    };
    const copyId = "published-chat:epic-1:clicked-owner:chat-1";
    signInAsClickedOwner();
    testState.projectedOwnerUserId = "clicked-owner";
    testState.useActualChatSessionRegistry = true;
    testState.ownerPoolState = "ready";
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: CHAT.hostId,
          kind: "remote",
          teamOwned: true,
          route: "relay",
        },
      ],
      readyComputers: [CHAT.hostId],
    });
    warmEpicAtHost(
      "epic-1",
      [
        chatProjection(CHAT.id, {
          hostId: CHAT.hostId,
          userId: "clicked-owner",
        }),
      ],
      CHAT.hostId,
    );
    onTestFinished(coolAllEpics);
    const task = warmEpicHandle();
    handleHostIds.set(task, CHAT.hostId);
    const pool = createIndexUnavailableChatHandle(
      taggedChat.instanceId,
      "clicked-owner",
    );
    pool.callbacks.onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        signInVerdict: null,
        details: closedWith("CHAT_INDEX_UNAVAILABLE", null),
      },
      null,
      null,
    );
    const openOnHost = () => {
      const owner = createChatHandle({
        instanceId: null,
        servingHostId: CHAT.hostId,
        scopeKey: "clicked-owner:owner-chat",
        expectedOwnerUserId: null,
      });
      owner.callbacks.onConnectionStatus("open", null, null, null);
      owner.callbacks.onWindowedSnapshot(clickedOwnerPoolSnapshot());
      return owner;
    };
    const owner = openOnHost();
    seedCanvas([taggedChat], taggedChat.instanceId);
    const { container } = render(
      <EpicSessionContext.Provider value={task}>
        <ChatServingWitnessContext.Provider value={witness}>
          {groupView([taggedChat], taggedChat.instanceId, true)}
        </ChatServingWitnessContext.Provider>
      </EpicSessionContext.Provider>,
    );
    const shown = (id: string) =>
      container.querySelector(`[data-testid="tile-${id}"]`) !== null;
    await waitFor(() => expect(shown(CHAT.id)).toBe(true));

    const registry = __getChatSessionRegistryForTests();
    act(() => {
      registry.releaseHandle("epic-1", CHAT.id, CHAT.hostId, owner.handle);
      registry.evictOldestEligibleForByteBudget();
    });
    expect(registry.peek("epic-1", CHAT.id, CHAT.hostId)).toBeNull();
    expect(shown(CHAT.id)).toBe(true);
    expect(shown(copyId)).toBe(false);

    act(() => {
      task.store.setState({ evictedChatIds: new Set([CHAT.id]) });
    });
    await waitFor(() => expect(shown(copyId)).toBe(true));
    expect(shown(CHAT.id)).toBe(false);

    act(() => {
      openOnHost();
    });
    await waitFor(() => expect(shown(CHAT.id)).toBe(true));
    expect(shown(copyId)).toBe(false);
  });

  it("keeps the live tile while its running host cannot open the chat and the cloud refuses the copy, and shows the refused copy once the host is away", async () => {
    const taggedChat: EpicCanvasTileRef = {
      ...CHAT,
      ownerUserId: "clicked-owner",
    };
    const copyId = "published-chat:epic-1:clicked-owner:chat-1";
    signInAsClickedOwner();
    testState.projectedOwnerUserId = "clicked-owner";
    testState.useActualChatSessionRegistry = true;
    testState.ownerPoolState = "ready";
    const owner = createChatHandle({
      instanceId: null,
      servingHostId: CHAT.hostId,
      scopeKey: "clicked-owner:owner-chat",
      expectedOwnerUserId: null,
    });
    const failOnHost = () =>
      owner.callbacks.onConnectionStatus(
        "reconnecting",
        null,
        {
          ...closedWith("CHAT_OPEN_FAILED", null),
          retryable: true,
        },
        null,
      );
    failOnHost();
    const pool = createIndexUnavailableChatHandle(
      taggedChat.instanceId,
      "clicked-owner",
    );
    seedCanvas([taggedChat], taggedChat.instanceId);
    const view = () => (
      <ChatServingWitnessContext.Provider value={witness}>
        {groupView([taggedChat], taggedChat.instanceId, true)}
      </ChatServingWitnessContext.Provider>
    );
    const { container, rerender } = render(view());
    const shown = (id: string) =>
      container.querySelector(`[data-testid="tile-${id}"]`) !== null;
    await waitFor(() => expect(shown(CHAT.id)).toBe(true));

    act(() => {
      pool.callbacks.onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: closedWith("CHAT_INDEX_UNAVAILABLE", null),
        },
        null,
        null,
      );
    });
    expect(pool.handle.store.getState().poolCopyRefusal).not.toBeNull();
    expect(shown(CHAT.id)).toBe(true);
    expect(shown(copyId)).toBe(false);

    act(failOnHost);
    expect(shown(CHAT.id)).toBe(true);
    expect(shown(copyId)).toBe(false);

    testState.ownerPoolState = "offline";
    rerender(view());
    await waitFor(() => expect(shown(copyId)).toBe(true));
    expect(shown(CHAT.id)).toBe(false);
  });

  it("uses the selected environment owner for a pool refusal while the sandbox is away", async () => {
    const selected: EpicCanvasTileRef = { ...CHAT, ownerUserId: "env_team" };
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "clicked-owner",
        userName: "Creator",
        email: "creator@example.test",
      },
      contextMetadata: { userId: "clicked-owner", username: "Creator" },
    });
    testState.useActualChatSessionRegistry = true;
    testState.projectedOwnerUserId = "env_team";
    testState.directoryEntries.set(
      CHAT.hostId,
      remoteEntry(CHAT.hostId, sandboxFacts("team-1")),
    );
    testState.ownerPoolState = "offline";
    const session = createIndexUnavailableChatHandle(
      selected.instanceId,
      "env_team",
    );
    session.callbacks.onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: "CHAT_INDEX_UNAVAILABLE",
          reason: "Chat index unavailable",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      },
      null,
      null,
    );
    seedCanvas([selected], selected.instanceId);
    render(witnessedGroupView());
    const copyId = "published-chat:epic-1:env_team:chat-1";
    await waitFor(() =>
      expect(testState.renderedTileRefs.get(copyId)).toMatchObject({
        type: "published-chat",
        ownerUserId: "env_team",
        hostId: POOL_HOST_ID,
      }),
    );
  });

  it("stops substituting a retained published copy when the qualified pool stream answers for another owner", () => {
    const selected: EpicCanvasTileRef = { ...CHAT, ownerUserId: "env_team" };
    const copyId = "published-chat:epic-1:env_team:chat-1";
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "clicked-owner",
        userName: "Creator",
        email: "creator@example.test",
      },
      contextMetadata: { userId: "clicked-owner", username: "Creator" },
    });
    testState.useActualChatSessionRegistry = true;
    testState.projectedOwnerUserId = "env_team";
    testState.ownerPoolState = "offline";
    const session = createIndexUnavailableChatHandle(
      selected.instanceId,
      "env_team",
    );
    session.callbacks.onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        signInVerdict: null,
        details: closedWith("CHAT_INDEX_UNAVAILABLE", null),
      },
      null,
      null,
    );
    seedCanvas([selected], selected.instanceId);
    const { container } = render(witnessedGroupView());
    const copy = () =>
      container.querySelector(`[data-testid="tile-${copyId}"]`);
    expect(copy()).not.toBeNull();

    act(() => {
      session.callbacks.onConnectionStatus("open", null, null, null);
      session.callbacks.onWindowedSnapshot(clickedOwnerPoolSnapshot());
    });

    expect(session.handle.store.getState().poolChatIdentityMismatch).toBe(true);
    expect(copy()).toBeNull();
    expect(
      container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
    ).not.toBeNull();
    expect(
      useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]
        ?.tilesByInstanceId[selected.instanceId],
    ).toEqual(selected);
  });

  it("keeps the clicked-owner pool copy through eviction only for its open instance", async () => {
    const clickedChat: EpicCanvasTileRef = {
      ...CHAT,
      ownerUserId: "clicked-owner",
    };
    const clickedCopyId = "published-chat:epic-1:clicked-owner:chat-1";
    const indexUnavailableReason: Parameters<
      ChatStreamCallbacks["onConnectionStatus"]
    >[1] = {
      kind: "fatalError",
      signInVerdict: null,
      details: {
        code: "CHAT_INDEX_UNAVAILABLE",
        reason: "CHAT_INDEX_UNAVAILABLE: chat index is unavailable.",
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    };
    testState.sessionHostId = "host-B";
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "clicked-owner",
        userName: "Clicked owner",
        email: "clicked-owner@example.test",
      },
      contextMetadata: {
        userId: "clicked-owner",
        username: "Clicked owner",
      },
    });
    testState.projectedOwnerUserId = "other-projection-owner";
    testState.useActualChatSessionRegistry = true;
    testState.directoryEntries.set(
      CHAT.hostId,
      remoteEntry(CHAT.hostId, sandboxFacts("team-1")),
    );
    const session = createIndexUnavailableChatHandle(
      clickedChat.instanceId,
      "clicked-owner",
    );
    session.callbacks.onConnectionStatus(
      "closed",
      indexUnavailableReason,
      null,
      null,
    );
    expect(session.handle.store.getState().fatalClose?.code).toBe(
      "CHAT_INDEX_UNAVAILABLE",
    );
    seedCanvas([clickedChat], clickedChat.instanceId);
    const { container, rerender } = render(
      groupView([clickedChat], clickedChat.instanceId, true),
    );

    await waitFor(() => {
      expect(testState.renderedTileRefs.has(clickedCopyId)).toBe(true);
    });
    expect(testState.renderedTileRefs.get(clickedCopyId)).toMatchObject({
      type: "published-chat",
      taskId: "epic-1",
      chatId: CHAT.id,
      ownerUserId: "clicked-owner",
      ownerHostId: CHAT.hostId,
      hostId: POOL_HOST_ID,
    });
    expect(
      testState.renderedTileRefs.has(
        "published-chat:epic-1:other-projection-owner:chat-1",
      ),
    ).toBe(false);

    const registry = __getChatSessionRegistryForTests();
    let evicted = false;
    let retainedBeforeEviction = false;
    act(() => {
      registry.releaseHandle(
        "epic-1",
        { chatId: CHAT.id, tileInstanceId: CHAT.instanceId },
        CHAT.hostId,
        session.handle,
      );
      retainedBeforeEviction = registry.listHandles().includes(session.handle);
      evicted = registry.evictOldestEligibleForByteBudget();
    });
    expect(retainedBeforeEviction).toBe(true);
    expect(evicted).toBe(true);
    expect(registry.listHandles()).not.toContain(session.handle);
    expect(
      container.querySelector(`[data-testid="tile-${clickedCopyId}"]`),
    ).not.toBeNull();
    expect(testState.renderedTileRefs.get(clickedCopyId)).toMatchObject({
      type: "published-chat",
      ownerUserId: "clicked-owner",
      hostId: POOL_HOST_ID,
    });

    const reopenedChat = {
      ...clickedChat,
      instanceId: "inst-chat-reopened",
    };
    testState.renderedTileRefs.clear();
    seedCanvas([reopenedChat], reopenedChat.instanceId);
    rerender(groupView([reopenedChat], reopenedChat.instanceId, true));
    expect(testState.renderedTileRefs.has(clickedCopyId)).toBe(false);
    expect(testState.renderedTileRefs.get(CHAT.id)).toMatchObject({
      type: "chat",
      instanceId: reopenedChat.instanceId,
    });
    expect(
      registry.peek(
        "epic-1",
        { chatId: CHAT.id, tileInstanceId: reopenedChat.instanceId },
        CHAT.hostId,
      ),
    ).toBeNull();

    const loadedChat = {
      ...clickedChat,
      instanceId: "inst-chat-loaded-window",
    };
    const loadedSession = createIndexUnavailableChatHandle(
      loadedChat.instanceId,
      "clicked-owner",
    );
    const snapshot = clickedOwnerPoolSnapshot();
    const skeleton = clickedOwnerPoolSkeleton(snapshot);
    act(() => {
      loadedSession.callbacks.onConnectionStatus("open", null, null, null);
      loadedSession.callbacks.onWindowedSnapshot(snapshot);
      loadedSession.callbacks.onSkeletonChunk(skeleton);
    });
    expect(loadedSession.handle.store.getState()).toMatchObject({
      connectionStatus: "open",
      snapshotLoaded: true,
      access: { role: "owner", ownerUserId: "clicked-owner" },
      transcriptWindow: {
        epoch: 1,
        rowCount: 1,
        skeletonComplete: true,
        invalidated: false,
      },
    });
    expect(
      loadedSession.handle.store
        .getState()
        .messages.map((message) => message.messageId),
    ).toEqual(["loaded-pool-message"]);
    expect(
      loadedSession.handle.store.getState().poolSnapshotSubscriptionId,
    ).not.toBeNull();
    testState.renderedTileRefs.clear();
    seedCanvas([loadedChat], loadedChat.instanceId);
    rerender(groupView([loadedChat], loadedChat.instanceId, true));
    expect(testState.renderedTileRefs.get(CHAT.id)).toMatchObject({
      type: "chat",
      instanceId: loadedChat.instanceId,
    });

    act(() => {
      loadedSession.callbacks.onConnectionStatus(
        "closed",
        indexUnavailableReason,
        null,
        null,
      );
    });
    expect(loadedSession.handle.store.getState().fatalClose?.code).toBe(
      "CHAT_INDEX_UNAVAILABLE",
    );

    await waitFor(() => {
      expect(testState.renderedTileRefs.has(clickedCopyId)).toBe(true);
    });
    expect(testState.renderedTileRefs.get(clickedCopyId)).toMatchObject({
      type: "published-chat",
      taskId: "epic-1",
      chatId: CHAT.id,
      ownerUserId: "clicked-owner",
      ownerHostId: CHAT.hostId,
      hostId: POOL_HOST_ID,
    });
    expect(
      testState.renderedTileRefs.has(
        "published-chat:epic-1:other-projection-owner:chat-1",
      ),
    ).toBe(false);
  });

  describe("a chat opened by address, tagged with an owner other than the one the address names, whose session the pool serves", () => {
    const TAG_OWNER = "clicked-owner";
    const ADDRESS_OWNER = "owner-b";
    const ADDRESS = { epicId: "epic-1", chatId: CHAT.id, hostId: CHAT.hostId };
    const PUBLIC_ID = "agt-public-1";
    const TAG_OWNER_COPY = "published-chat:epic-1:clicked-owner:chat-1";
    const ADDRESS_OWNER_COPY = "published-chat:epic-1:owner-b:chat-1";
    const taggedChat: EpicCanvasTileRef = { ...CHAT, ownerUserId: TAG_OWNER };

    function holdExpectation(ownerUserId: string, checked: boolean): string {
      fileOverSeededCanvas({ ownerUserId, publicId: PUBLIC_ID }, PUBLIC_ID);
      const entry = readChatOpenExpectation(ADDRESS);
      if (entry === null) throw new Error("no expectation is held");
      if (checked) markChatOpenExpectationChecked(ADDRESS, entry.token);
      return entry.token;
    }

    /** A session's scope ends in the token of the expectation it was built under. */
    function scopeBuiltUnder(token: string): string {
      return `clicked-owner:pool-chat\u0000${token}`;
    }

    function closeSession(
      session: { readonly callbacks: ChatStreamCallbacks },
      details: FatalErrorDetails,
    ): void {
      session.callbacks.onConnectionStatus(
        "closed",
        { kind: "fatalError", signInVerdict: null, details },
        null,
        null,
      );
    }

    beforeEach(() => {
      __resetChatOpenExpectationsForTests();
      useAuthStore.getState().setSignedIn(
        {
          userId: TAG_OWNER,
          userName: "Clicked owner",
          email: "c@example.test",
        },
        { userId: TAG_OWNER, username: "Clicked owner" },
        [],
      );
      testState.projectedOwnerUserId = TAG_OWNER;
      testState.useActualChatSessionRegistry = true;
      useEpicCanvasStore
        .getState()
        .openEpicTabWithId(VIEW_TAB_ID, ADDRESS.epicId, "Epic 1");
      seedCanvas([taggedChat], taggedChat.instanceId);
    });

    afterEach(() => {
      __resetChatOpenExpectationsForTests();
      useAuthStore.getState().setSignedOut();
      testState.projectedOwnerUserId = "user-1";
      testState.renderedTileRefs.clear();
      testState.tileSessionAddresses.clear();
    });

    function poolSessionClosed(token: string, details: FatalErrorDetails) {
      const session = createChatHandle({
        instanceId: taggedChat.instanceId,
        servingHostId: POOL_HOST_ID,
        scopeKey: scopeBuiltUnder(token),
        expectedOwnerUserId: "clicked-owner",
      });
      closeSession(session, details);
      return session;
    }

    function mountTagged() {
      return render(
        <ChatServingWitnessContext.Provider value={witness}>
          {groupView([taggedChat], taggedChat.instanceId, true)}
        </ChatServingWitnessContext.Provider>,
      );
    }

    const BELOW_LINE = closedWith("INCOMPATIBLE", { major: 1, minor: 48 });

    it("leaves a checked expectation pinned when a warm pool slot was never selected by the tile", async () => {
      const token = holdExpectation(TAG_OWNER, true);
      testState.tileSessionAddresses.set(taggedChat.instanceId, {
        chatId: CHAT.id,
        tileInstanceId: taggedChat.instanceId,
      });
      poolSessionClosed(token, BELOW_LINE);

      mountTagged();

      await waitFor(() => {
        expect(readChatOpenExpectation(ADDRESS)?.token).toBe(token);
      });
      expect(readChatOpenExpectation(ADDRESS)).toMatchObject({
        expected: { ownerUserId: TAG_OWNER },
        checked: true,
      });
    });

    it("reads the chat's shared session when the binding recorded it: the host, not the pool, serves the tagged tile", async () => {
      const token = holdExpectation(TAG_OWNER, true);
      testState.tileSessionAddresses.set(taggedChat.instanceId, CHAT.id);
      const session = createChatHandle({
        instanceId: null,
        servingHostId: CHAT.hostId,
        scopeKey: scopeBuiltUnder(token),
        expectedOwnerUserId: null,
      });
      closeSession(session, BELOW_LINE);

      mountTagged();

      await waitFor(() => {
        expect(readChatOpenExpectation(ADDRESS)?.token).not.toBe(token);
      });
      expect(readChatOpenExpectation(ADDRESS)).toMatchObject({
        expected: { ownerUserId: TAG_OWNER, publicId: PUBLIC_ID },
        checked: true,
      });
    });

    it("does not read the warm pool slot's old close once the binding moved to the owner's session: the owner's close is", async () => {
      const toastError = vi.spyOn(toast, "error");
      onTestFinished(() => {
        toastError.mockRestore();
      });
      const token = holdExpectation(TAG_OWNER, true);
      testState.tileSessionAddresses.set(taggedChat.instanceId, CHAT.id);
      // The pool slot the tile held keeps an old refusal of this expectation.
      const warm = createChatHandle({
        instanceId: taggedChat.instanceId,
        servingHostId: POOL_HOST_ID,
        scopeKey: scopeBuiltUnder(token),
        expectedOwnerUserId: "clicked-owner",
      });
      closeSession(warm, closedWith(CHAT_EXPECTATION_UNCONFIRMED_CODE, null));
      // The owner's own session, the one the binding reported, says the line.
      const owner = createChatHandle({
        instanceId: null,
        servingHostId: CHAT.hostId,
        scopeKey: scopeBuiltUnder(token),
        expectedOwnerUserId: null,
      });
      closeSession(owner, BELOW_LINE);

      mountTagged();

      await waitFor(() => {
        expect(readChatOpenExpectation(ADDRESS)?.token).not.toBe(token);
      });
      expect(readChatOpenExpectation(ADDRESS)).toMatchObject({
        expected: { ownerUserId: TAG_OWNER, publicId: PUBLIC_ID },
        checked: true,
      });
      expect(toastError).not.toHaveBeenCalled();
      expect(
        useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]
          ?.tilesByInstanceId[taggedChat.instanceId],
      ).toBeDefined();
    });

    it("retires the tile on the owner session's refusal, saying it once, when the binding reported the owner's session", async () => {
      const toastError = vi.spyOn(toast, "error");
      onTestFinished(() => {
        toastError.mockRestore();
      });
      const token = holdExpectation(TAG_OWNER, true);
      testState.tileSessionAddresses.set(taggedChat.instanceId, CHAT.id);
      const owner = createChatHandle({
        instanceId: null,
        servingHostId: CHAT.hostId,
        scopeKey: scopeBuiltUnder(token),
        expectedOwnerUserId: null,
      });
      closeSession(owner, closedWith(CHAT_EXPECTATION_MISMATCH_CODE, null));

      // Another tab stays, so retiring the refused one empties no pane.
      seedCanvas([taggedChat, SPEC], taggedChat.instanceId);
      render(
        <ChatServingWitnessContext.Provider value={witness}>
          {groupView([taggedChat, SPEC], taggedChat.instanceId, true)}
        </ChatServingWitnessContext.Provider>,
      );

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledTimes(1);
      });
      expect(toastError.mock.calls[0]?.[0]).toBe(AGENT_NOT_IDENTIFIED_NOTICE);
      expect(
        useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]
          ?.tilesByInstanceId[taggedChat.instanceId],
      ).toBeUndefined();
    });

    it.each([
      ["not yet confirmed", false],
      ["confirmed", true],
    ] as const)(
      "gives a second tile of the address the same answer as the first, the expectation being the address's, %s",
      async (_name, checked) => {
        const token = holdExpectation(TAG_OWNER, checked);
        const second = placeSecondTileOfSeededAddress(taggedChat);
        for (const tile of [taggedChat, second]) {
          testState.tileSessionAddresses.set(tile.instanceId, {
            chatId: CHAT.id,
            tileInstanceId: tile.instanceId,
          });
          const session = createChatHandle({
            instanceId: tile.instanceId,
            servingHostId: POOL_HOST_ID,
            scopeKey: scopeBuiltUnder(token),
            expectedOwnerUserId: "clicked-owner",
          });
          closeSession(session, closedWith("INCOMPATIBLE", null));
        }
        seedCanvas([taggedChat, second], second.instanceId);

        const { container, rerender } = render(
          groupView([taggedChat, second], second.instanceId, true),
        );
        const layer = (instanceId: string) =>
          container.querySelector(`[data-tab-instance-id="${instanceId}"]`);
        const copyIn = (instanceId: string) =>
          layer(instanceId)?.querySelector(
            `[data-testid="tile-${TAG_OWNER_COPY}"]`,
          ) ?? null;
        const assertSelectedAnswer = (selected: string, other: string) => {
          expect(layer(selected)?.getAttribute("data-selected")).toBe("true");
          expect(layer(other)?.getAttribute("data-selected")).not.toBe("true");
          if (checked) {
            expect(copyIn(selected)).not.toBeNull();
          } else {
            expect(
              layer(selected)?.querySelector(`[data-testid="tile-${CHAT.id}"]`),
            ).not.toBeNull();
            expect(copyIn(selected)).toBeNull();
          }
        };

        await waitFor(() =>
          assertSelectedAnswer(second.instanceId, taggedChat.instanceId),
        );
        rerender(groupView([taggedChat, second], taggedChat.instanceId, true));
        await waitFor(() =>
          assertSelectedAnswer(taggedChat.instanceId, second.instanceId),
        );
      },
    );

    it.each([
      {
        name: "forfeits the open it arrived beside",
        forfeits: true,
      },
      { name: "arrives with no open ever held", forfeits: false },
    ])(
      "renders a tile tagged with another owner as an ordinary one when it $name: the published copy of its own owner, and never the open's",
      async ({ forfeits }) => {
        let token = "no-expectation";
        if (forfeits) {
          // The open is held beside an untagged tile; the tagged tile
          // arrives and forfeits it.
          seedCanvas([CHAT], CHAT.instanceId);
          token = holdExpectation(ADDRESS_OWNER, true);
        }
        poolSessionClosed(token, closedWith("INCOMPATIBLE", null));
        seedCanvas(
          forfeits
            ? [{ ...CHAT, instanceId: HELD_OPEN_TILE }, taggedChat]
            : [taggedChat],
          taggedChat.instanceId,
        );
        expect(readChatOpenExpectation(ADDRESS)).toBeNull();

        mountTagged();

        await waitFor(() => {
          expect(testState.renderedTileRefs.has(TAG_OWNER_COPY)).toBe(true);
        });
        expect(testState.renderedTileRefs.has(ADDRESS_OWNER_COPY)).toBe(false);
      },
    );

    it("shows the published copy for a rejection of a checked expectation's open, as an open with no address does", async () => {
      const token = holdExpectation(TAG_OWNER, true);
      poolSessionClosed(token, closedWith("INCOMPATIBLE", null));

      mountTagged();

      await waitFor(() => {
        expect(testState.renderedTileRefs.has(TAG_OWNER_COPY)).toBe(true);
      });
    });

    it("keeps the ordinary fatal surface, with no published copy, for a rejection of an expectation not yet checked", async () => {
      const token = holdExpectation(TAG_OWNER, false);
      poolSessionClosed(
        token,
        closedWith("INCOMPATIBLE", { major: 1, minor: 48 }),
      );

      const { container } = mountTagged();

      await waitFor(() => {
        expect(
          container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
        ).not.toBeNull();
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(testState.renderedTileRefs.has(TAG_OWNER_COPY)).toBe(false);
      expect(readChatOpenExpectation(ADDRESS)?.token).toBe(token);
    });
  });
});

describe("<TabGroupView /> a chat opened by address whose session closed fatally", () => {
  const ADDRESS = { epicId: "epic-1", chatId: CHAT.id, hostId: CHAT.hostId };
  const EXPECTED = { ownerUserId: "owner-b", publicId: "agt-public-1" };
  let toastError!: MockInstance<typeof toast.error>;

  function holdExpectation(checked: boolean): string {
    fileOverSeededCanvas(EXPECTED, "agt-public-1");
    const entry = readChatOpenExpectation(ADDRESS);
    if (entry === null) throw new Error("no expectation is held");
    if (checked) markChatOpenExpectationChecked(ADDRESS, entry.token);
    return entry.token;
  }

  function closeWith(token: string, details: FatalErrorDetails): void {
    testState.fatalCloseByChatId.set(CHAT.id, { token, details });
  }

  beforeEach(() => {
    toastError = vi.spyOn(toast, "error");
    __resetChatOpenExpectationsForTests();
    testState.sessionHostId = CHAT.hostId;
    seedCanvas([CHAT], CHAT.instanceId);
  });

  afterEach(() => {
    cleanup();
    toastError.mockRestore();
    __resetChatOpenExpectationsForTests();
    testState.fatalCloseByChatId.clear();
    testState.tileSessionAddresses.clear();
    testState.sessionHostId = null;
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
  });

  it("reissues a checked expectation, closing nothing and saying nothing, when the close verifies the peer's chat.subscribe line below 1.49", async () => {
    const token = holdExpectation(true);
    closeWith(token, closedWith("INCOMPATIBLE", { major: 1, minor: 48 }));

    const view = render(groupView([CHAT], CHAT.instanceId, true));
    expect(readChatOpenExpectation(ADDRESS)?.token).toBe(token);

    testState.tileSessionAddresses.set(CHAT.instanceId, CHAT.id);
    view.rerender(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(readChatOpenExpectation(ADDRESS)?.token).not.toBe(token);
    });
    expect(readChatOpenExpectation(ADDRESS)).toMatchObject({
      expected: EXPECTED,
      checked: true,
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it.each([
    ["an unchecked expectation", false],
    ["a checked expectation, for a method that is missing", true],
  ])(
    "leaves %s as it is for an INCOMPATIBLE close that is not a verified line",
    async (_title, checked) => {
      const token = holdExpectation(checked);
      closeWith(
        token,
        closedWith("INCOMPATIBLE", checked ? null : { major: 1, minor: 48 }),
      );

      testState.tileSessionAddresses.set(CHAT.instanceId, CHAT.id);
      render(groupView([CHAT], CHAT.instanceId, true));
      await act(async () => {
        await Promise.resolve();
      });

      expect(readChatOpenExpectation(ADDRESS)?.token).toBe(token);
      expect(toastError).not.toHaveBeenCalled();
    },
  );
});

describe("the owner a mounted chat tile is showing", () => {
  const SURFACE_QUERY = {
    epicId: "epic-1",
    chatId: CHAT.id,
    hostId: CHAT.hostId,
    ownerUserId: undefined,
  } as const;
  const ADDRESS = { epicId: "epic-1", chatId: CHAT.id, hostId: CHAT.hostId };

  /** The serving host's lease is ready, or taken down until the next ready. */
  function setServingLease(status: "ready" | "down"): void {
    const authority = readyHost(CHAT.hostId);
    if (status === "down") authority.goCold(CHAT.hostId);
    else authority.connectComputer(CHAT.hostId);
  }

  beforeEach(() => {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "clicked-owner", userName: "U", email: "u@example.com" },
        { userId: "clicked-owner", username: "U" },
        [],
      );
    setServingLease("ready");
  });

  afterEach(() => {
    cleanup();
    __resetChatOpenExpectationsForTests();
  });

  /** A live body over a session whose baseline loaded on its open connection. */
  function mountLoadedLiveBody(instanceId: string) {
    const session = createChatHandle({
      instanceId,
      servingHostId: CHAT.hostId,
      scopeKey: "clicked-owner:pool-chat\u0000no-expectation",
      expectedOwnerUserId: null,
    });
    const snapshot = clickedOwnerPoolSnapshot();
    act(() => {
      session.callbacks.onConnectionStatus("open", null, null, null);
      session.callbacks.onWindowedSnapshot(snapshot);
      session.callbacks.onSkeletonChunk(clickedOwnerPoolSkeleton(snapshot));
    });
    const view = renderHook(() =>
      useChatTileLiveSurface({
        ...SURFACE_QUERY,
        instanceId,
        ownerTag: undefined,
        handle: session.handle,
        address: { chatId: CHAT.id, tileInstanceId: instanceId },
      }),
    );
    const revision = renderHook(() => useChatTileSurfaceRevision());
    return {
      session,
      view,
      revision,
      read: () => readChatTileSurfaceOwner({ ...SURFACE_QUERY, instanceId }),
    };
  }

  it("names the owner the live body's loaded baseline committed, only for its own occurrence", () => {
    const { read } = mountLoadedLiveBody("inst-live");

    expect(read()).toBe("clicked-owner");
    expect(
      readChatTileSurfaceOwner({
        ...SURFACE_QUERY,
        instanceId: "inst-live",
        ownerUserId: "owner-b",
      }),
    ).toBeNull();
    expect(
      readChatTileSurfaceOwner({
        ...SURFACE_QUERY,
        instanceId: "inst-other",
      }),
    ).toBeNull();
  });

  it("proves nothing while the serving lease is not ready, and again once it is", () => {
    setServingLease("down");
    const { read, revision } = mountLoadedLiveBody("inst-live");
    expect(read()).toBeNull();
    const before = revision.result.current;

    act(() => {
      setServingLease("ready");
    });

    expect(read()).toBe("clicked-owner");
    expect(revision.result.current).not.toBe(before);
  });

  it("stops proving when the connection moves past the committed baseline though the snapshot still reads loaded", () => {
    const { session, read, revision } = mountLoadedLiveBody("inst-live");
    expect(read()).toBe("clicked-owner");
    const before = revision.result.current;

    act(() => {
      session.handle.store.setState((state) => ({
        connectionEpoch: state.connectionEpoch + 1,
      }));
    });

    expect(session.handle.store.getState().snapshotLoaded).toBe(true);
    expect(read()).toBeNull();
    expect(revision.result.current).not.toBe(before);
  });

  it("stops proving inside the same act that moved the connection, before any commit of the new evidence", () => {
    const { session, read } = mountLoadedLiveBody("inst-live");
    expect(read()).toBe("clicked-owner");

    act(() => {
      session.handle.store.setState((state) => ({
        connectionEpoch: state.connectionEpoch + 1,
      }));
      expect(read()).toBeNull();
    });
  });

  it("keeps the replacing body's proof when the replaced body's cleanup runs late", () => {
    const old = mountLoadedLiveBody("inst-live");
    // The tile's body remounts over the same session before the old one is torn down.
    const current = renderHook(() =>
      useChatTileLiveSurface({
        ...SURFACE_QUERY,
        instanceId: "inst-live",
        ownerTag: undefined,
        handle: old.session.handle,
        address: { chatId: CHAT.id, tileInstanceId: "inst-live" },
      }),
    );
    expect(old.read()).toBe("clicked-owner");

    old.view.unmount();

    expect(old.read()).toBe("clicked-owner");
    current.unmount();
    expect(old.read()).toBeNull();
  });

  it("proves nothing once another session is acquired at the tile's address, though the old session's own proof is intact, before any body commits the new one", () => {
    const { session, read } = mountLoadedLiveBody("inst-live");
    expect(read()).toBe("clicked-owner");
    // The registry's disposal of the displaced session is held, so its
    // baseline, owner, close and lease all stand while the registry replaces it.
    const disposal = vi
      .spyOn(session.handle, "dispose")
      .mockImplementation(() => undefined);

    act(() => {
      const displacing = createChatHandle({
        instanceId: "inst-live",
        servingHostId: CHAT.hostId,
        scopeKey: "displaced:pool-chat\u0000no-expectation",
        expectedOwnerUserId: null,
      });
      displacing.callbacks.onConnectionStatus("open", null, null, null);
      const snapshot = clickedOwnerPoolSnapshot();
      displacing.callbacks.onWindowedSnapshot(snapshot);
      displacing.callbacks.onSkeletonChunk(clickedOwnerPoolSkeleton(snapshot));
      expect(displacing.handle.store.getState().snapshotLoaded).toBe(true);
      expect(displacing.handle).not.toBe(session.handle);
      const old = session.handle.store.getState();
      expect(disposal).toHaveBeenCalled();
      expect(old.connectionStatus).toBe("open");
      expect(old.snapshotLoaded).toBe(true);
      expect(old.transcriptBaselineEpoch).toBe(old.connectionEpoch);
      expect(old.access?.ownerUserId).toBe("clicked-owner");
      expect(old.fatalClose).toBeNull();
      expect(
        useSelectionAuthorityStore
          .getState()
          .leases.find((lease) => lease.hostId === CHAT.hostId)?.status,
      ).toBe("ready");
      // Nothing about the old session moved; it is no longer the one the
      // registry holds at the address.
      expect(read()).toBeNull();
    });

    disposal.mockRestore();
    session.handle.dispose();
  });

  it("never gives a live tile the proof of an owner whose row a disabled cloud list still holds: the branch stays live on its own healthy session, and the selected surface is the live body's", async () => {
    // A's row is retained in the list's cache while the list is not enabled,
    // as a disabled query still returns what it last fetched.
    const previousSessionHost = testState.sessionHostId;
    testState.sessionHostId = CHAT.hostId;
    testState.retainedCloudRows = [
      cloudRow(CHAT.id, "owner-a", CHAT.hostId, false),
    ];
    onTestFinished(() => {
      testState.sessionHostId = previousSessionHost;
      testState.retainedCloudRows = null;
      testState.renderedTileRefs.clear();
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    });
    seedCanvas([CHAT], CHAT.instanceId);
    // An ordinary open, no expectation held: B's body shows its own baseline.
    const { read } = mountLoadedLiveBody(CHAT.instanceId);
    expect(read()).toBe("clicked-owner");

    const { container } = render(groupView([CHAT], CHAT.instanceId, true));

    await waitFor(() => {
      expect(
        container.querySelector(`[data-testid="tile-${CHAT.id}"]`),
      ).not.toBeNull();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      container.querySelectorAll('[data-testid^="tile-published-chat:"]'),
    ).toHaveLength(0);
    expect(
      [...testState.renderedTileRefs.keys()].filter((key) =>
        key.startsWith("published-chat:"),
      ),
    ).toEqual([]);
    expect(read()).toBe("clicked-owner");
  });

  it("proves nothing for a warm session once its body has unmounted", () => {
    const { session, view, read } = mountLoadedLiveBody("inst-live");
    expect(read()).toBe("clicked-owner");

    view.unmount();

    expect(
      __getChatSessionRegistryForTests().peek(
        "epic-1",
        { chatId: CHAT.id, tileInstanceId: "inst-live" },
        CHAT.hostId,
      ),
    ).toBe(session.handle);
    expect(session.handle.store.getState().snapshotLoaded).toBe(true);
    expect(read()).toBeNull();
  });

  describe("beside a published copy of the same tile", () => {
    const copyOf = (ownerUserId: string): PublishedChatTileRef => ({
      id: `published-chat:epic-1:${ownerUserId}:${CHAT.id}`,
      instanceId: "inst-live",
      type: "published-chat",
      name: "Chat",
      hostId: CHAT.hostId,
      taskId: "epic-1",
      chatId: CHAT.id,
      ownerUserId,
      ownerHostId: CHAT.hostId,
    });

    function mountCopySurface(
      input: Readonly<{
        ref: PublishedChatTileRef | null;
        hidden: boolean;
      }>,
    ) {
      return renderHook(() =>
        useChatTileCopySurface({
          ...SURFACE_QUERY,
          instanceId: "inst-live",
          ownerTag: undefined,
          ref: input.ref,
          hidden: input.hidden,
          enabled: true,
        }),
      );
    }

    it("names the copy's owner while the copy is mounted, and the live body's again once it is gone", () => {
      const { read } = mountLoadedLiveBody("inst-live");
      const copy = mountCopySurface({ ref: copyOf("owner-b"), hidden: false });

      expect(read()).toBe("owner-b");

      copy.unmount();

      expect(read()).toBe("clicked-owner");
    });

    it("names nobody for a deleted or revoked chat whose copy is withheld, and the live body's again once it is not", () => {
      const { read } = mountLoadedLiveBody("inst-live");
      const withheld = mountCopySurface({ ref: null, hidden: true });

      expect(read()).toBeNull();

      withheld.unmount();

      expect(read()).toBe("clicked-owner");
    });

    it("keeps proving the copy's owner while another reader of the registry loads a session at the tile's address, and nothing once the copy is gone", () => {
      const copy = mountCopySurface({ ref: copyOf("owner-b"), hidden: false });
      const read = () =>
        readChatTileSurfaceOwner({ ...SURFACE_QUERY, instanceId: "inst-live" });
      expect(read()).toBe("owner-b");

      // A probe of the owner's session: a real registry session at the same
      // instance address with its baseline loaded, and no live body publishing it.
      act(() => {
        const probe = createChatHandle({
          instanceId: "inst-live",
          servingHostId: CHAT.hostId,
          scopeKey: "probe:pool-chat\u0000no-expectation",
          expectedOwnerUserId: null,
        });
        probe.callbacks.onConnectionStatus("open", null, null, null);
        const snapshot = clickedOwnerPoolSnapshot();
        probe.callbacks.onWindowedSnapshot(snapshot);
        probe.callbacks.onSkeletonChunk(clickedOwnerPoolSkeleton(snapshot));
        expect(probe.handle.store.getState().snapshotLoaded).toBe(true);
        expect(read()).toBe("owner-b");
      });
      expect(read()).toBe("owner-b");

      copy.unmount();

      expect(read()).toBeNull();
    });

    it("reads a copy of another occurrence as nothing", () => {
      const copy = mountCopySurface({ ref: copyOf("owner-b"), hidden: false });

      expect(
        readChatTileSurfaceOwner({
          ...SURFACE_QUERY,
          instanceId: "inst-live",
          hostId: "host-elsewhere",
        }),
      ).toBeNull();
      copy.unmount();
    });
  });

  it("follows the owner the session's access names, never the one it committed before", () => {
    const { session, read } = mountLoadedLiveBody("inst-live");

    act(() => {
      session.handle.store.setState({
        access: { role: "owner", ownerUserId: "owner-b", canAct: false },
      });
    });

    expect(read()).toBe("owner-b");
  });

  it("is retracted when the body unmounts", () => {
    const { view, read, revision } = mountLoadedLiveBody("inst-live");
    const before = revision.result.current;

    view.unmount();

    expect(read()).toBeNull();
    expect(revision.result.current).not.toBe(before);
  });

  it("is retracted for a new viewer of the same session", () => {
    const { read } = mountLoadedLiveBody("inst-live");

    act(() => {
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "someone-else", userName: "U", email: "u@example.com" },
          { userId: "someone-else", username: "U" },
          [],
        );
    });

    expect(read()).toBeNull();
  });

  it("is retracted, with its revision moving, when a token is filed at the address with no session rebuilt", () => {
    const { read, revision } = mountLoadedLiveBody("inst-live");
    expect(read()).toBe("clicked-owner");
    const before = revision.result.current;

    act(() => {
      installChatOpenExpectation(
        ADDRESS,
        { ownerUserId: "owner-b", publicId: "agt-public-1" },
        "agt-public-1",
      );
    });

    expect(read()).toBeNull();
    expect(revision.result.current).not.toBe(before);
  });
});

describe("<TabGroupView /> split pane tools and Close group", () => {
  beforeEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useSelectionAuthorityStore.getState().reset();
  });

  afterEach(() => {
    cleanup();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useSelectionAuthorityStore.getState().reset();
  });

  it("shows Split group right and Close group on each pane, and closing one pane leaves the other pane and its tabs intact", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-split-close", "Split Close");
    const firstTab: EpicCanvasTileRef = {
      ...SPEC,
      id: "spec-left",
      instanceId: "inst-left",
      name: "Left Spec",
    };
    const secondTab: EpicCanvasTileRef = {
      ...SPEC,
      id: "spec-right",
      instanceId: "inst-right",
      name: "Right Spec",
    };

    store.openTileInTab(tabId, firstTab);
    const firstPaneId =
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.activePaneId;
    if (firstPaneId === null || firstPaneId === undefined) {
      throw new Error("expected first pane");
    }
    store.splitPaneWithNode(tabId, firstPaneId, "right", secondTab);

    const root = useEpicCanvasStore.getState().canvasByTabId[tabId]?.root;
    if (root === undefined || root === null || root.kind !== "group") {
      throw new Error("expected two-pane split group");
    }
    const panes = root.children.filter(
      (child): child is TilePane => child.kind === "pane",
    );
    expect(panes).toHaveLength(2);
    const [leftPane, rightPane] = panes;

    render(
      <QueryClientProvider client={routingMenuQueryClient}>
        <TooltipProvider>
          <PaneVisibilityContext.Provider value>
            <TabGroupView
              epicId="epic-split-close"
              tabId={tabId}
              pane={leftPane}
            />
            <TabGroupView
              epicId="epic-split-close"
              tabId={tabId}
              pane={rightPane}
            />
          </PaneVisibilityContext.Provider>
        </TooltipProvider>
      </QueryClientProvider>,
    );

    expect(
      screen.getAllByRole("button", { name: "Split group right" }),
    ).toHaveLength(2);
    const closeButtons = screen.getAllByRole("button", { name: "Close group" });
    expect(closeButtons).toHaveLength(2);
    for (const button of closeButtons) {
      expect(button.getAttribute("data-testid")).toBe("tab-strip-close-group");
    }

    fireEvent.click(closeButtons[0]);

    const after = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (
      after === undefined ||
      after.root === null ||
      after.root.kind !== "pane"
    ) {
      throw new Error("expected single surviving pane after closing one pane");
    }
    expect(after.root.id).toBe(rightPane.id);
    expect(after.root.tabInstanceIds).toEqual([secondTab.instanceId]);
    expect(after.tilesByInstanceId[secondTab.instanceId]?.id).toBe(
      secondTab.id,
    );
    expect(after.tilesByInstanceId[firstTab.instanceId]).toBeUndefined();
  });
});

describe("<TabGroupView /> reading an artifact tab through the index lane", () => {
  const sessions: ArtifactIndexSession[] = [];

  function laneSession(lane: FakeEpicIndexLane): ArtifactIndexSession {
    const session = indexSessionOnLane("epic-1", lane);
    sessions.push(session);
    return session;
  }

  function laneGroupView(session: ArtifactIndexSession): ReactNode {
    return (
      <ArtifactIndexSessionContext.Provider value={session}>
        {groupView([SPEC], SPEC.instanceId, true)}
      </ArtifactIndexSessionContext.Provider>
    );
  }

  beforeEach(() => {
    window.localStorage.clear();
    testState.missingArtifactIds.clear();
  });

  afterEach(() => {
    cleanup();
    for (const session of sessions.splice(0)) session.dispose();
    testState.missingArtifactIds.clear();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  it("draws the tile for a live pin, and says deleted when the pin turns deleted though the projection still holds the artifact", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.upsert([entryOf(SPEC.id, {})]);
    seedCanvas([SPEC], SPEC.instanceId);
    const { container } = render(laneGroupView(laneSession(lane)));
    await waitFor(() =>
      expect(
        container.querySelector(`[data-testid="tile-${SPEC.id}"]`),
      ).not.toBeNull(),
    );

    act(() => lane.remove([markerOf(SPEC.id)]));

    await waitFor(() =>
      expect(
        container.querySelector('[data-testid="deleted-node-body"]'),
      ).not.toBeNull(),
    );
    expect(screen.getByText("This node was deleted.")).toBeTruthy();
    expect(
      container.querySelector(`[data-testid="tile-${SPEC.id}"]`),
    ).toBeNull();
  });

  it("says the artifact no longer exists for an id the computer does not know, though the projection holds it", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    seedCanvas([SPEC], SPEC.instanceId);
    const { container } = render(laneGroupView(laneSession(lane)));

    await waitFor(() =>
      expect(
        container.querySelector('[data-testid="missing-node-body"]'),
      ).not.toBeNull(),
    );
    expect(screen.getByText("This artifact no longer exists.")).toBeTruthy();
    expect(
      container.querySelector('[data-testid="deleted-node-body"]'),
    ).toBeNull();
  });

  it("draws the tile while the pin has no answer, though the projection lacks the artifact", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.upsert([entryOf(SPEC.id, {})]);
    testState.missingArtifactIds.add(SPEC.id);
    seedCanvas([SPEC], SPEC.instanceId);
    const session = laneSession(lane);
    const { container } = render(laneGroupView(session));
    // Before the lane answers, nothing is said about the artifact.
    expect(
      container.querySelector('[data-testid="deleted-node-body"]'),
    ).toBeNull();
    expect(
      container.querySelector('[data-testid="missing-node-body"]'),
    ).toBeNull();
    await waitFor(() =>
      expect(
        container.querySelector(`[data-testid="tile-${SPEC.id}"]`),
      ).not.toBeNull(),
    );
  });

  it.each(["live", "deleted"] as const)(
    "waits for confirmed paged records before showing a %s artifact",
    async (indexAnswer) => {
      taskSelection.enabled = true;
      const task = openStoreForTest({
        epicId: "epic-1",
        userId: "user-1",
        factories: silentLaneFactories(),
        writeCommand: null,
      });
      onTestFinished(() => {
        taskSelection.enabled = false;
        task.dispose();
      });
      task.store.setState({
        snapshotLoaded: true,
        artifactRecordMode: {
          pair: "state2Index1",
          authorityEpoch: "epoch-1",
          replicaGeneration: 1,
          cycle: 1,
        },
      });
      testState.missingArtifactIds.add(SPEC.id);
      seedCanvas([SPEC], SPEC.instanceId);
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      lane.setIndexConfirmed(false);
      const session = laneSession(lane);
      const tree = (
        confirmed: ArtifactIndexSession | null,
        retained: ArtifactIndexSession | null,
      ) => (
        <EpicSessionContext.Provider value={task}>
          <ArtifactIndexSessionContext.Provider value={confirmed}>
            <ArtifactIndexDisplaySessionContext.Provider value={retained}>
              {groupView([SPEC], SPEC.instanceId, true)}
            </ArtifactIndexDisplaySessionContext.Provider>
          </ArtifactIndexSessionContext.Provider>
        </EpicSessionContext.Provider>
      );
      const { rerender } = render(tree(null, null));

      expect(screen.getByRole("status").textContent).toBe("Loading…");
      expect(screen.queryByTestId("deleted-node-body")).toBeNull();
      expect(screen.queryByTestId(`tile-${SPEC.id}`)).toBeNull();

      act(() => {
        if (indexAnswer === "live") lane.upsert([entryOf(SPEC.id, {})]);
        else lane.remove([markerOf(SPEC.id)]);
        lane.setIndexConfirmed(true);
      });
      rerender(tree(session, session));

      const testId =
        indexAnswer === "live" ? `tile-${SPEC.id}` : "deleted-node-body";
      const settled = await screen.findByTestId(testId);
      expect(screen.queryByText("Loading…")).toBeNull();
      if (indexAnswer === "live") {
        act(() => {
          session.setTaskSelectionHeld(true);
          task.store.setState({ artifactRecordMode: null });
        });
        rerender(tree(null, session));
        expect(screen.getByTestId(testId)).toBe(settled);
        expect(screen.queryByTestId("deleted-node-body")).toBeNull();
      }
    },
  );

  it("keeps an open document mounted when the task changes from whole-list to paged records", () => {
    taskSelection.enabled = true;
    const task = openStoreForTest({
      epicId: "epic-1",
      userId: "user-1",
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    onTestFinished(() => {
      taskSelection.enabled = false;
      task.dispose();
    });
    const mode = {
      pair: "state1" as const,
      authorityEpoch: "old-epoch",
      replicaGeneration: 1,
      cycle: 1,
    };
    task.store.setState({ snapshotLoaded: true, artifactRecordMode: mode });
    seedCanvas([SPEC], SPEC.instanceId);
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.upsert([entryOf(SPEC.id, {})]);
    const session = laneSession(lane);
    const tree = (index: ArtifactIndexSession | null) => (
      <EpicSessionContext.Provider value={task}>
        <ArtifactIndexSessionContext.Provider value={index}>
          {groupView([SPEC], SPEC.instanceId, true)}
        </ArtifactIndexSessionContext.Provider>
      </EpicSessionContext.Provider>
    );
    const { rerender } = render(tree(null));
    const testId = `tile-${SPEC.id}`;
    const mounted = screen.getByTestId(testId);

    act(() => {
      testState.missingArtifactIds.add(SPEC.id);
      task.store.setState({
        artifactRecordMode: {
          ...mode,
          pair: "state2Index1",
          authorityEpoch: "epoch-1",
          cycle: 2,
        },
      });
    });
    rerender(tree(null));
    expect(screen.getByTestId(testId)).toBe(mounted);

    rerender(tree(session));
    act(() => session.flush());
    expect(session.pinAnswerConfirmed(SPEC.id)).toBe(true);
    expect(screen.getByTestId(testId)).toBe(mounted);
  });

  it("says deleted by the projection where the task has no index session", async () => {
    testState.missingArtifactIds.add(SPEC.id);
    seedCanvas([SPEC], SPEC.instanceId);

    const { container } = render(groupView([SPEC], SPEC.instanceId, true));

    await waitFor(() =>
      expect(
        container.querySelector('[data-testid="deleted-node-body"]'),
      ).not.toBeNull(),
    );
    expect(
      container.querySelector(`[data-testid="tile-${SPEC.id}"]`),
    ).toBeNull();
  });

  it("closes the tab from the deleted body", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.remove([markerOf(SPEC.id)]);
    seedCanvas([SPEC], SPEC.instanceId);
    render(laneGroupView(laneSession(lane)));

    fireEvent.click(await screen.findByTestId("deleted-node-close"));

    const after = useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID];
    expect(after?.tilesByInstanceId[SPEC.instanceId]).toBeUndefined();
  });

  it("keeps the tile where this device deleted the artifact", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.remove([markerOf(SPEC.id)]);
    seedCanvas([SPEC], SPEC.instanceId);
    act(() => useEpicCanvasStore.getState().markArtifactSelfDeleted(SPEC.id));
    const { container } = render(laneGroupView(laneSession(lane)));

    await waitFor(() =>
      expect(
        container.querySelector(`[data-testid="tile-${SPEC.id}"]`),
      ).not.toBeNull(),
    );
    expect(
      container.querySelector('[data-testid="deleted-node-body"]'),
    ).toBeNull();
  });
  describe("a body held for the current user", () => {
    const HELD_USER = "user-1";
    const opened: OpenedStoreForTest[] = [];

    afterEach(() => {
      vi.restoreAllMocks();
      for (const store of opened.splice(0)) store.dispose();
    });

    /** The task's session, opened for `HELD_USER`, which holds SPEC's body from another session. */
    function heldBodyTask(): OpenedStoreForTest {
      const task = openStoreForTest({
        epicId: "epic-1",
        userId: HELD_USER,
        factories: silentLaneFactories(),
        writeCommand: null,
      });
      opened.push(task);
      vi.spyOn(
        __getOpenEpicRegistryForTests(),
        "heldArtifactBodies",
      ).mockReturnValue([
        {
          artifactId: SPEC.id,
          source: task,
          sourceRecord: null,
          binding: undefined,
          ownsBinding: () => true,
          release: () => undefined,
        },
      ]);
      return task;
    }

    const projections: ReadonlyArray<
      readonly [string, (task: OpenedStoreForTest) => void]
    > = [
      ["lists the artifact live", () => undefined],
      [
        "holds a tombstone for it",
        (task) => {
          testState.missingArtifactIds.add(SPEC.id);
          act(() =>
            task.store.setState({
              deletedArtifacts: {
                byId: {
                  [SPEC.id]: {
                    id: SPEC.id,
                    kind: "spec",
                    title: "Doc",
                    deletedAt: "2026-12-04T00:00:00.000Z",
                    status: null,
                  },
                },
                allIds: [SPEC.id],
              },
            }),
          );
        },
      ],
    ];

    it.each(projections)(
      "keeps the tile when the computer does not know the artifact, whatever the projection %s",
      async (_name, project) => {
        const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
        const task = heldBodyTask();
        project(task);
        seedCanvas([SPEC], SPEC.instanceId);
        const session = laneSession(lane);

        const { container } = render(
          <EpicSessionContext.Provider value={task}>
            {laneGroupView(session)}
          </EpicSessionContext.Provider>,
        );

        await waitFor(() =>
          expect(
            indexPinOf(session.store.getState(), SPEC.id)?.answer,
          ).toBeTruthy(),
        );
        expect(
          container.querySelector(`[data-testid="tile-${SPEC.id}"]`),
        ).not.toBeNull();
        expect(
          container.querySelector('[data-testid="missing-node-body"]'),
        ).toBeNull();
      },
    );
  });
});
