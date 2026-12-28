/**
 * Proves that the three sidebar open/close flows fixed for the back/forward
 * navigation regression commit through the route-aware opener boundary
 * (`useEpicNestedFocusNavigation` -> `prepareOpen.../prepareClose...`)
 * instead of calling raw canvas store actions directly. See the decision
 * artifact "Nested Focus Opener Boundary".
 *
 * `useEpicNestedFocusNavigation` is mocked with a spy that still invokes the
 * `prepare` callback (mirrors `file-row-navigation.test.tsx`), so each
 * assertion checks both that the boundary was called AND that the
 * underlying prepare/close logic ran with the right arguments.
 *
 * Root-create and single-delete still route through a `prepare*FocusTarget`
 * store action per item - root-create through the tile-open seam
 * (`openTile` -> `resolveTileOpen` -> `executeTileOpen` ->
 * `prepareOpenTileInTabFocusTargetFromSource`, since the freshly-created
 * tile lands on a canvas with no pane to anchor into yet), single-delete
 * through `prepareCloseCanvasTabFocusTarget` - so the canvas store mock
 * deliberately omits raw `openTileInTab`: a regression back to calling it
 * directly throws instead of silently passing.
 *
 * Bulk delete batches every close into ONE boundary call instead of one per
 * item - closing each tab through its own `prepareCloseCanvasTabFocusTarget`
 * would let an intermediate iteration's fallback focus (itself also being
 * deleted) get pushed as a route entry. Its mock backs `closeCanvasTab` /
 * `canvasByTabId` with the REAL `closeTab` reducer and the REAL
 * `getCurrentNestedFocusTarget` reader (both unmocked production code), so
 * the assertions check an actual post-batch focus target rather than a
 * canned stand-in. Revert-proofing here comes from asserting `navigateNested`
 * fires exactly ONCE per batch (a per-item loop fires N times) with a target
 * that is a genuine survivor / the unchanged current focus.
 */
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import { EMPTY_RECORD_STAND_INS } from "@/stores/epics/open-epic/types";
import { EMPTY_CHAT_MIGRATION_SLICE } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { idleWriteAdmission } from "@/stores/epics/open-epic/test-support/write-admission-fixture";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { Mock } from "vitest";
import type {
  DeleteArtifactResponse,
  DeleteChatResponse,
} from "@traycer/protocol/host";
import type { NestedFocusTarget } from "@/lib/epic-nested-focus-route";
import { closeTab } from "@/stores/epics/canvas/actions";
import type { EpicCanvasState } from "@/stores/epics/canvas/types";

interface TestTreeNode {
  readonly id: string;
  readonly parentId: string | null;
  readonly title: string;
  readonly type: "spec" | "ticket" | "story" | "review" | "chat";
  readonly status: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

interface TestRecord {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly type: TestTreeNode["type"];
  readonly status: number | null;
  readonly hostId: string;
}

interface OpenArtifactLookupEntry {
  readonly paneId: string;
  readonly instanceId: string;
}

interface TestState {
  readonly navigateNested: Mock;
  readonly prepareOpenTileInTabFocusTargetFromSource: Mock;
  readonly prepareOpenTilePreviewInTabFocusTargetFromSource: Mock;
  readonly prepareOpenTileInBackgroundTabFocusTargetFromSource: Mock;
  readonly prepareOpenTileInPaneFocusTargetFromSource: Mock;
  readonly prepareCloseCanvasTabFocusTarget: Mock;
  readonly trackOpenedCanvasTile: Mock;
  readonly createArtifactMutate: Mock;
  readonly deleteArtifactMutate: Mock;
  readonly deleteArtifactMutateAsync: Mock;
  readonly deleteChatMutateAsync: Mock;
  readonly localDeleteArtifact: Mock;
  readonly markArtifactSelfDeleted: Mock;
  readonly unmarkArtifactSelfDeleted: Mock;
  readonly openArtifactByKey: Map<string, OpenArtifactLookupEntry>;
  canvasByTabId: Record<string, EpicCanvasState | undefined>;
  ownArtifactDeletionTabs: ReadonlyMap<string, symbol>;
  createdArtifactId: string;
  activeArtifactId: string | null;
  expandedIds: ReadonlySet<string>;
  tree: {
    readonly rootIds: readonly string[];
    readonly childrenByParent: Readonly<Record<string, readonly string[]>>;
    readonly nodeById: Readonly<Record<string, TestTreeNode | undefined>>;
  };
  records: readonly TestRecord[];
  permissionRole: "owner" | "editor" | "viewer" | null;
}

const testState = vi.hoisted<TestState>(() => ({
  navigateNested: vi.fn(
    (
      _epicId: string,
      _tabId: string,
      prepare: () => NestedFocusTarget | null,
    ) => prepare(),
  ),
  // The freshly-created root has no canvas yet (`canvasByTabId[TAB_ID]` is
  // unseeded), so `resolveTileOpen` lands on the empty-canvas plan and the
  // executor dispatches this one specifically - see the file header.
  prepareOpenTileInTabFocusTargetFromSource: vi.fn((): NestedFocusTarget => ({
    paneId: "pane-new",
    tileInstanceId: "instance-new",
  })),
  prepareOpenTilePreviewInTabFocusTargetFromSource: vi.fn(),
  prepareOpenTileInBackgroundTabFocusTargetFromSource: vi.fn(),
  prepareOpenTileInPaneFocusTargetFromSource: vi.fn(),
  prepareCloseCanvasTabFocusTarget: vi.fn((): NestedFocusTarget => ({
    paneId: "fallback-pane",
    tileInstanceId: "fallback-instance",
  })),
  trackOpenedCanvasTile: vi.fn(),
  createArtifactMutate: vi.fn(),
  deleteArtifactMutate: vi.fn(),
  deleteArtifactMutateAsync: vi.fn(),
  deleteChatMutateAsync: vi.fn(),
  localDeleteArtifact: vi.fn(),
  markArtifactSelfDeleted: vi.fn(),
  unmarkArtifactSelfDeleted: vi.fn(),
  openArtifactByKey: new Map<string, OpenArtifactLookupEntry>(),
  canvasByTabId: {},
  ownArtifactDeletionTabs: new Map(),
  createdArtifactId: "new-spec-1",
  activeArtifactId: null,
  expandedIds: new Set<string>(),
  tree: {
    rootIds: [],
    childrenByParent: {},
    nodeById: {},
  },
  records: [],
  permissionRole: "owner",
}));

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

// The panel re-provides its own `StreamRuntimeContext` for the host its pin
// resolved to. `null` is that hook's FOLLOWING answer, so the panel falls back
// to the ambient binding this suite supplies - the client every assertion here
// is about. Which transport the pin resolves to is a different question, and
// it has its own suite: `use-surface-host-stream-binding.test.tsx`.
// The hook returns the value to PROVIDE: the ambient binding while following
// (this suite's), the pin's own once built, null while pending. Following here.
vi.mock("@/hooks/host/use-surface-host-stream-binding", async () => {
  const { use } = await import("react");
  const { StreamRuntimeContext } =
    await import("@/lib/host/stream-runtime-context");
  return { useSurfaceHostStreamBinding: () => use(StreamRuntimeContext) };
});

vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation: () => testState.navigateNested,
}));

// The artifact panel now hosts a search box; keep its host query inert so these
// tree-focused tests need no QueryClient. An empty query renders no results.
vi.mock("@/hooks/epic/use-epic-search-artifacts-query", () => ({
  useEpicSearchArtifacts: () => ({
    computerNeeded: false,
    isSuccess: false,
    isError: false,
    isFetching: false,
    data: undefined,
    error: null,
    refetch: () => undefined,
  }),
}));

vi.mock("@/hooks/epic/use-epic-artifact-share-query", () => ({
  useArtifactShareOffer: () => ({ offered: false, reason: null }),
}));

vi.mock("@/hooks/epic/use-epic-export-artifacts-mutation", () => ({
  useEpicExportArtifacts: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/components/epic-canvas/dnd/epic-canvas-dnd-context-value", () => ({
  useEpicCanvasDnd: () => ({
    activeSource: null,
    dropPreview: null,
    interactionLocked: false,
    clearDropPreview: () => undefined,
  }),
}));

vi.mock("@/components/epic-canvas/add-node-dropdown", () => ({
  AddNodeDropdown: (props: {
    readonly children: ReactNode;
    readonly onAdd: (type: string) => void;
  }) => (
    <div>
      {props.children}
      <button
        type="button"
        data-testid="epic-sidebar-add-artifact-root-spec"
        onClick={() => props.onAdd("spec")}
      >
        Add spec
      </button>
    </div>
  ),
}));

vi.mock("@/components/epic-canvas/add-node-options", () => ({
  ARTIFACT_PANEL_EXCLUDED_TYPES: [],
}));

vi.mock("@/components/epic-canvas/sidebar/epic-sidebar-sort-menu", () => ({
  ArtifactSortMenu: (props: { readonly disabled: boolean }) => (
    <button type="button" disabled={props.disabled}>
      Sort artifacts
    </button>
  ),
}));

vi.mock("@/components/epic-canvas/sidebar/epic-terminal-sidebar", () => ({
  TerminalsPanelActions: () => null,
  TerminalsPanelBody: () => null,
}));

vi.mock("@/components/epic-canvas/git-diff/git-diff-panel-body-live", () => ({
  GitDiffPanelBodyLive: () => null,
}));

vi.mock("@/components/epic-canvas/git-diff/git-diff-panel-actions", () => ({
  GitDiffPanelActions: () => null,
}));

vi.mock("@/components/chat/chat-progress-icon", () => ({
  ChatProgressIcon: () => <span data-testid="chat-sidebar-spinner" />,
}));

vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: (props: { readonly children: ReactNode }) => props.children,
  DropdownMenuTrigger: (props: { readonly children: ReactNode }) =>
    props.children,
  DropdownMenuContent: (props: { readonly children: ReactNode }) => (
    <div>{props.children}</div>
  ),
  DropdownMenuItem: (props: {
    readonly children: ReactNode;
    readonly onSelect: () => void;
    readonly "data-testid": string;
    readonly disabled: boolean;
  }) => (
    <button
      type="button"
      data-testid={props["data-testid"]}
      disabled={props.disabled}
      onClick={props.onSelect}
    >
      {props.children}
    </button>
  ),
  DropdownMenuSeparator: () => null,
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: (props: { readonly children: ReactNode }) => props.children,
  TooltipTrigger: (props: { readonly children: ReactNode }) => props.children,
  TooltipContent: (props: { readonly children: ReactNode }) => (
    <div>{props.children}</div>
  ),
}));

vi.mock("@/components/ui/sidebar", () => ({
  Sidebar: (props: {
    readonly children: ReactNode;
    readonly "data-testid": string;
    readonly "data-left-panel-id": string;
  }) => (
    <aside
      data-testid={props["data-testid"]}
      data-left-panel-id={props["data-left-panel-id"]}
    >
      {props.children}
    </aside>
  ),
  SidebarContent: (props: { readonly children: ReactNode }) => (
    <div>{props.children}</div>
  ),
  SidebarGroup: (props: { readonly children: ReactNode }) => (
    <div>{props.children}</div>
  ),
  SidebarGroupContent: (props: { readonly children: ReactNode }) => (
    <div>{props.children}</div>
  ),
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-1",
}));

vi.mock("@/hooks/worktree/use-latest-conversation-workspace-seed", () => ({
  useLatestConversationWorkspaceSeed: () => ({ seed: null, pending: false }),
}));

vi.mock("@/hooks/worktree/use-worktree-get-binding-query", () => ({
  useWorktreeGetBinding: () => ({
    data: { binding: null, missingWorktreePaths: [] },
    isError: false,
    isPending: false,
  }),
}));

vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  useEpicArchiveChats: () => ({ mutate: vi.fn(), isPending: false }),
  useEpicCreateChatForHostClient: () => ({
    mutate: vi.fn(),
    isPending: false,
  }),
  useEpicDeleteChat: () => ({
    mutate: vi.fn(),
    mutateAsync: testState.deleteChatMutateAsync,
    isPending: false,
  }),
  useEpicDeleteChatInBatch: () => ({
    mutate: vi.fn(),
    mutateAsync: testState.deleteChatMutateAsync,
    isPending: false,
  }),
  useEpicRenameChat: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/lib/host/runtime", () => ({
  useHostBinding: () => null,
  useHostClient: () => ({ getActiveHostId: () => "host-1" }),
  // The SPINE, a separate export.
  useHostRuntimeClient: () => ({ getActiveHostId: () => "host-1" }),
}));

vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: () => ({ getActiveHostId: () => "host-1" }),
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => ({ hostId: "host-1" }),
}));

// The Mobile simulators panel's presence rule, asked for on every render of the
// panel host. Left out for the same two reasons the search query above is: its
// real hook issues a `simulator.status` host query, and it reads the host
// binding through the `@/lib/host` barrel. This fixture has no runtime binding.
vi.mock(
  "@/components/epic-canvas/sidebar/use-simulator-panel-availability",
  () => ({
    useSimulatorPanelAvailability: () => ({
      localHostRunsSimulators: false,
      hasSimulatorRecords: false,
    }),
  }),
);

vi.mock("@/hooks/epic/use-epic-node-mutations", () => ({
  useEpicCreateArtifact: () => ({
    mutate: (
      variables: {
        readonly epicId: string;
        readonly parentId: string | null;
        readonly artifactType: string;
        readonly title: string;
      },
      options: {
        readonly onSuccess: (result: { readonly artifactId: string }) => void;
        readonly onError: () => void;
      },
    ) => {
      testState.createArtifactMutate(variables);
      options.onSuccess({ artifactId: testState.createdArtifactId });
    },
    mutateAsync: (variables: {
      readonly epicId: string;
      readonly parentId: string | null;
      readonly artifactType: string;
      readonly title: string;
    }) => {
      testState.createArtifactMutate(variables);
      return Promise.resolve({ artifactId: testState.createdArtifactId });
    },
    isPending: false,
  }),
  useEpicDeleteArtifact: () => ({
    mutate: (
      variables: { readonly epicId: string; readonly artifactId: string },
      options: {
        readonly onSuccess: () => void;
        readonly onError: () => void;
      },
    ) => {
      testState.deleteArtifactMutate(variables);
      options.onSuccess();
    },
    mutateAsync: testState.deleteArtifactMutateAsync,
    isPending: false,
  }),
  useEpicDeleteArtifactInBatch: () => ({
    mutate: (
      variables: { readonly epicId: string; readonly artifactId: string },
      options: {
        readonly onSuccess: () => void;
        readonly onError: () => void;
      },
    ) => {
      testState.deleteArtifactMutate(variables);
      options.onSuccess();
    },
    mutateAsync: testState.deleteArtifactMutateAsync,
    isPending: false,
  }),
  useEpicRenameArtifact: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/providers/use-open-epic-handle", () => ({
  // The chat write-routing gate reads the session through the
  // NON-throwing accessor. `null` here is the honest double: this suite
  // mounts no epic store, and no session means no epic write path to gate.
  useMaybeOpenEpicHandle: () => null,
  useOpenEpicHandle: () => ({
    epicId: "epic-1",
    store: {
      getState: () => {
        // The task fields are the ones `useEpicStore` reads, so a press-time
        // re-read of the store (the bot rule's) sees the same task.
        const task = fakeEpicStoreState();
        return {
          ...task,
          ...idleWriteAdmission,
          deleteArtifact: testState.localDeleteArtifact,
          renameArtifact: vi.fn(),
          artifacts: {
            ...task.artifacts,
            byId: {
              ...task.artifacts.byId,
              [testState.createdArtifactId]: {
                id: testState.createdArtifactId,
                kind: "spec",
                title: "Spec",
              },
            },
          },
        };
      },
      subscribe: () => () => undefined,
    },
  }),
}));

// Deliberately omits raw `openTileInTab`: a regression back to calling it
// directly instead of the `prepare*FocusTarget` boundary throws (`... is not
// a function`) instead of silently passing. `closeCanvasTab` IS present here
// (the bulk-delete boundary batches through it deliberately - see file
// header), backed by the real `closeTab` reducer against `canvasByTabId` so
// `getCurrentNestedFocusTarget` in production code computes a real result.
vi.mock("@/stores/epics/canvas/store", () => ({
  trackOpenedCanvasTile: testState.trackOpenedCanvasTile,
  findOpenArtifactInTab: (tabId: string, nodeId: string) => {
    const mapped = testState.openArtifactByKey.get(`${tabId}:${nodeId}`);
    if (mapped !== undefined) return mapped;
    const canvas = testState.canvasByTabId[tabId];
    if (
      canvas === undefined ||
      canvas.root === null ||
      canvas.root.kind !== "pane"
    ) {
      return null;
    }
    for (const instanceId of canvas.root.tabInstanceIds) {
      const tile = canvas.tilesByInstanceId[instanceId];
      if (tile !== undefined && tile.id === nodeId) {
        return { paneId: canvas.root.id, instanceId };
      }
    }
    return null;
  },
  useActiveEpicArtifactId: () => testState.activeArtifactId,
  useActiveEpicArtifactRef: () =>
    testState.activeArtifactId === null
      ? null
      : { id: testState.activeArtifactId, type: "spec" },
  useEpicCanvasStore: Object.assign(
    (selector: (state: unknown) => unknown) =>
      selector({
        closeCanvasTab: (tabId: string, paneId: string, tileTabId: string) => {
          const current = testState.canvasByTabId[tabId];
          if (current === undefined) return;
          testState.canvasByTabId[tabId] = closeTab(current, paneId, tileTabId);
        },
        markArtifactSelfDeleted: testState.markArtifactSelfDeleted,
        openTilePreviewInTab: vi.fn(),
        pendingRootCreatesByEpic: {},
        preAckRootCreatesByEpic: {},
        promotePreviewInTab: vi.fn(),
        prepareCloseCanvasTabFocusTarget:
          testState.prepareCloseCanvasTabFocusTarget,
        renameArtifactInTab: vi.fn(),
        unmarkArtifactSelfDeleted: testState.unmarkArtifactSelfDeleted,
      }),
    {
      // `openTileWithNavigation` (the tile-open seam) reads this imperative
      // form: `canvasByTabId` for the resolver, `tabsById[tabId].epicId` to
      // decide whether to wrap the prepare in `navigateNested`, and the
      // `prepare*FromSource` actions the executor dispatches into. Only the
      // `*FromSource` boundary functions are exposed here - never a raw
      // `openTileInTab` mutation - so a regression back to mutating the
      // canvas directly throws instead of silently passing (see file header).
      subscribe: () => () => undefined,
      setState: (
        update: (state: TestState) => {
          readonly ownArtifactDeletionTabs: ReadonlyMap<string, symbol>;
        },
      ) => {
        testState.ownArtifactDeletionTabs =
          update(testState).ownArtifactDeletionTabs;
      },
      getState: () => ({
        canvasByTabId: testState.canvasByTabId,
        ownArtifactDeletionTabs: testState.ownArtifactDeletionTabs,
        markArtifactSelfDeleted: testState.markArtifactSelfDeleted,
        tabsById: { [TAB_ID]: { epicId: EPIC_ID } },
        prepareOpenTileInTabFocusTargetFromSource:
          testState.prepareOpenTileInTabFocusTargetFromSource,
        prepareOpenTilePreviewInTabFocusTargetFromSource:
          testState.prepareOpenTilePreviewInTabFocusTargetFromSource,
        prepareOpenTileInBackgroundTabFocusTargetFromSource:
          testState.prepareOpenTileInBackgroundTabFocusTargetFromSource,
        prepareOpenTileInPaneFocusTargetFromSource:
          testState.prepareOpenTileInPaneFocusTargetFromSource,
      }),
    },
  ),
  useIsActiveEpicArtifact: () => false,
}));

vi.mock("@/stores/epics/epic-sidebar-expansion-store", () => ({
  useEpicSidebarEffectiveExpanded: () => testState.expandedIds,
  useEpicSidebarExpansionStore: (selector: (state: unknown) => unknown) =>
    selector({
      collapse: vi.fn(),
      collapseAll: vi.fn(),
      expand: vi.fn(),
      forgetCollapsed: vi.fn(),
    }),
}));

// The rail's shape and its per-panel Hide/Show live beside the bijection
// now, not on the panel store, so the sidebar's two reads are
// stubbed where they are actually imported from.
vi.mock("@/lib/layout/rail-view", () => ({
  useLayoutRail: () => [{ kind: "panel", id: "railArtifacts" }],
  usePanelVisibilityOverrides: () => ({}),
}));
vi.mock("@/stores/epics/left-panel-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/stores/epics/left-panel-store")>()),
  DEFAULT_LEFT_PANEL_ID: "artifacts",
  isChatFilterActive: () => false,
  useAcknowledgedRootCreatePending: () => null,
  useActiveLeftPanelId: () => "artifacts",
  useArtifactSort: () => ({ field: "updated", direction: "desc" }),
  useArtifactTypeFilter: () => [],
  useChatFilter: () => ({ origin: "all", ownership: "all" }),
  useChatSort: () => ({ field: "updated", direction: "desc" }),
  useCommentsPanelRevealed: () => false,
  useEpicLeftPanelStore: (selector: (state: unknown) => unknown) =>
    selector({
      clearAcknowledgedRootCreatePending: vi.fn(),
      clearLocalRootCreatePending: vi.fn(),
      panelSectionCollapsedByPanelId: {},
      setAcknowledgedRootCreatePending: vi.fn(),
      setActivePanelId: vi.fn(),
      setLocalRootCreatePending: vi.fn(),
    }),
  useLocalRootCreatePending: () => null,
}));

vi.mock("@/lib/epic-selectors", () => ({
  useEpicCommentRoomAvailability: () => ({ kind: "available" }),
  useAncestorIds: () => new Set<string>(),
  useChildIds: (parentId: string) =>
    testState.tree.childrenByParent[parentId] ?? [],
  useEpicActiveAgentIds: () => new Set<string>(),
  useChatById: () => null,
  useEpicArtifact: (artifactId: string | null) => {
    if (artifactId === null) return null;
    const node = testState.tree.nodeById[artifactId];
    if (node === undefined) return null;
    return {
      id: node.id,
      kind: node.type,
      title: node.title,
      updatedAt: node.updatedAt,
    };
  },
  useEpicArtifactRecords: () => testState.records,
  useEpicFileArtifactViewer: () => null,
  useEpicArtifactStatus: (artifactId: string) =>
    testState.tree.nodeById[artifactId]?.status ?? null,
  useEpicConnectionStatus: () => "open",
  useEpicNodeHostId: () => "host-1",
  // Archive/delete bulk actions pair this array with selected ids. Chat tile
  // teardown stays hook-owned; this suite's navigateNested assertions cover
  // artifact closes only.
  useEpicNodeHostIds: (nodeIds: ReadonlyArray<string>) =>
    nodeIds.map(
      (nodeId) =>
        testState.records.find((record) => record.id === nodeId)?.hostId ??
        "host-1",
    ),
  useEpicNodeOwnerKind: () => "chat",
  useEpicPermissionRole: () => testState.permissionRole,
  useEpicShown: () => true,
  useEpicSnapshotMeta: () => ({ epicLight: { title: "Test epic" } }),
  useEpicTreeIndex: () => testState.tree,
  useEpicTreeNode: (nodeId: string) => testState.tree.nodeById[nodeId] ?? null,
  useRootIds: () => testState.tree.rootIds,
}));

function fakeEpicStoreState() {
  const chatRecords = testState.records.filter(
    (record) => record.type === "chat",
  );
  return {
    commentThreads: { byArtifactId: {} },
    // Whether the chat record list has answered, which decides how the
    // delete dialog words nested agents. Settled here: this suite is about
    // where focus lands after a delete, and the disclosure's own readings
    // are covered in `epic-sidebar-selection-mode.test.tsx`.
    chatRecordListAuthoritative: true,
    snapshotLoaded: true,
    aheadTakenBack: null,
    // The tree index, because the row-level tree reads subscribe HERE now
    // rather than through `useEpicTreeIndex`. A row that used to take the
    // whole slice re-rendered on every record change; it now selects its own
    // answer out of the store, so this fake has to carry what production
    // reads. Same object the `epic-selectors` fake hands back, so the two
    // mocks cannot disagree about the shape of the tree.
    tree: testState.tree,
    artifacts: {
      allIds: testState.records
        .filter((record) => record.type !== "chat")
        .map((record) => record.id),
      byId: Object.fromEntries(
        testState.records.map((record) => [
          record.id,
          {
            id: record.id,
            kind: record.type,
            status: record.status,
            title: record.name,
            createdAt: 1,
            parentId: record.parentId,
            updatedAt: 1,
          },
        ]),
      ),
    },
    // Fed to `useEpicNodeHostIds`/`useSurfaceHostPin` (`useMaybeEpicStore`),
    // built from the same `testState.records` the tree/artifacts above read.
    // What the bot rule reads of a chat. A parentless chat is a bot, so a
    // second bot the deletes never touch keeps the task from losing its last.
    chats: {
      allIds: [...chatRecords.map((record) => record.id), "chat-survivor"],
      byId: Object.fromEntries(
        [
          ...chatRecords.map((record) => ({
            id: record.id,
            title: record.name,
            hostId: record.hostId,
            chatKind: record.parentId === null ? "bot" : "agent",
          })),
          {
            id: "chat-survivor",
            title: "Survivor bot",
            hostId: "host-1",
            chatKind: "bot",
          },
        ].map((chat) => [
          chat.id,
          {
            ...chat,
            archivedAt: null,
            pendingMove: false,
            createdAt: 0,
            updatedAt: 0,
          },
        ]),
      ),
    },
    artifactRecordMode: WHOLE_LIST_MODE,
    recordStandIns: EMPTY_RECORD_STAND_INS,
    chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
    deletedArtifacts: { allIds: [], byId: {} },
  };
}

vi.mock("@/hooks/use-epic-store", () => ({
  useEpicStore: (selector: (state: unknown) => unknown) =>
    selector(fakeEpicStoreState()),
  useMaybeEpicStore: (selector: (state: unknown) => unknown) =>
    selector(fakeEpicStoreState()),
}));

// `importOriginal` rather than a fixed replacement: `resolveTileOpen` (the
// tile-open seam's placement resolver) imports the real, pure
// `tilePlacementForCategory` / `DEFAULT_TILE_PLACEMENT_SETTINGS` straight from
// this module, and `openTileWithNavigation` reads
// `useSettingsStore.getState().tilePlacement` imperatively - a fixed factory
// that dropped either would leave the resolver calling `undefined(...)`.
vi.mock("@/stores/settings/settings-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/settings/settings-store")>();
  const state = {
    artifactIconColorMode: "none",
    artifactIconColors: {
      chat: undefined,
      review: undefined,
      spec: undefined,
      story: undefined,
      ticket: undefined,
    },
    tilePlacement: actual.DEFAULT_TILE_PLACEMENT_SETTINGS,
    uiFontSize: actual.DEFAULT_UI_FONT_SIZE,
  };
  return {
    ...actual,
    useSettingsStore: Object.assign(
      (selector: (settingsState: typeof state) => unknown) => selector(state),
      {
        getState: () => state,
        // `theme-applier` subscribes at module load, and this graph reaches it.
        subscribe: () => () => undefined,
      },
    ),
  };
});

import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicLeftPanelHost } from "@/components/epic-canvas/sidebar/epic-sidebar";

const TAB_ID = "tab-1";
const EPIC_ID = "epic-1";

/** The panel host reads comment threads over a query, so it needs a client. */
function renderPanel() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SnapshotLoadingProvider
        value={{ snapshotLoaded: true, snapshotFetchError: null }}
      >
        <EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />
      </SnapshotLoadingProvider>
    </QueryClientProvider>,
  );
}

describe("sidebar navigation boundary (back/forward regression fixes)", () => {
  beforeEach(() => {
    testState.deleteArtifactMutateAsync.mockImplementation(
      ({ artifactId }: { readonly artifactId: string }) => {
        testState.records = testState.records.filter(
          (record) => record.id !== artifactId,
        );
        return Promise.resolve({
          deleted: true,
        } satisfies DeleteArtifactResponse);
      },
    );
    testState.deleteChatMutateAsync.mockResolvedValue({
      deleted: true,
      publicationChatId: null,
      outcome: "applied",
    } satisfies DeleteChatResponse);
    testState.prepareCloseCanvasTabFocusTarget.mockReset();
    testState.prepareCloseCanvasTabFocusTarget.mockReturnValue({
      paneId: "fallback-pane",
      tileInstanceId: "fallback-instance",
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    testState.activeArtifactId = null;
    testState.expandedIds = new Set<string>();
    testState.tree = { rootIds: [], childrenByParent: {}, nodeById: {} };
    testState.records = [];
    testState.permissionRole = "owner";
    testState.openArtifactByKey.clear();
    testState.canvasByTabId = {};
    testState.ownArtifactDeletionTabs = new Map();
    testState.createdArtifactId = "new-spec-1";
  });

  it("routes root-create-then-open through navigateNested + prepareOpenTileInTabFocusTargetFromSource", async () => {
    renderPanel();

    fireEvent.click(screen.getByTestId("epic-sidebar-add-artifact-root-spec"));
    // The create settles on its promise, a microtask after the click.
    await act(() => Promise.resolve());

    expect(testState.createArtifactMutate).toHaveBeenCalledWith(
      expect.objectContaining({ epicId: EPIC_ID, parentId: null }),
    );
    // The boundary must be the thing that opens the freshly-created tile -
    // asserting only on `prepareOpenTileInTabFocusTargetFromSource` would
    // also pass a raw `openTileInTab(...)` call reached via some other path,
    // so both the boundary call and the prepare call underneath it are
    // checked.
    expect(testState.navigateNested).toHaveBeenCalledWith(
      EPIC_ID,
      TAB_ID,
      expect.any(Function),
      "user",
    );
    // `TAB_ID` has no seeded canvas (`canvasByTabId[TAB_ID]` is unset), so
    // `openTileWithNavigation` resolves against the empty canvas
    // `createEmptyCanvas()` falls back to. `resolveTileOpen`'s
    // `anchorPaneId` is `null` for a root-less canvas, so the plan is
    // `open-in-pane` with `paneId: null` and the executor dispatches
    // `prepareOpenTileInTabFocusTargetFromSource` (the empty-canvas opener),
    // not the pane-targeted variant.
    expect(
      testState.prepareOpenTileInTabFocusTargetFromSource,
    ).toHaveBeenCalledWith(
      TAB_ID,
      expect.objectContaining({
        id: testState.createdArtifactId,
        type: "spec",
      }),
      "direct_ui",
    );
  });

  it("routes single artifact delete-close through navigateNested + prepareCloseCanvasTabFocusTarget", async () => {
    seedSingleArtifact();
    testState.openArtifactByKey.set(`${TAB_ID}:spec-root`, {
      paneId: "pane-1",
      instanceId: "instance-1",
    });

    renderPanel();

    fireEvent.click(screen.getByTestId("epic-sidebar-more-spec-root"));
    fireEvent.click(screen.getByTestId("epic-sidebar-delete-spec-root"));
    fireEvent.click(screen.getByTestId("confirm-action"));

    await waitFor(() => {
      expect(testState.deleteArtifactMutate).toHaveBeenCalledWith(
        confirmedRootSpecDelete("spec-root"),
      );
    });
    expect(testState.navigateNested).toHaveBeenCalledWith(
      EPIC_ID,
      TAB_ID,
      expect.any(Function),
      "user",
    );
    expect(testState.prepareCloseCanvasTabFocusTarget).toHaveBeenCalledWith(
      TAB_ID,
      "pane-1",
      "instance-1",
    );
  });

  it("batches bulk delete of 3 open tabs (including the active one) into one navigateNested call that focuses the surviving tile", async () => {
    seedArtifactTriple();
    testState.canvasByTabId[TAB_ID] = buildCanvasWithTiles(
      [
        { instanceId: "tab-d", contentId: "spec-d", name: "D" },
        { instanceId: "tab-a", contentId: "spec-a", name: "A" },
        { instanceId: "tab-b", contentId: "spec-b", name: "B" },
        { instanceId: "tab-c", contentId: "spec-c", name: "C" },
      ],
      "tab-a",
    );

    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "Select artifacts" }));
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    fireEvent.click(
      screen.getByTestId("epic-sidebar-delete-selected-artifacts"),
    );
    fireEvent.click(screen.getByTestId("confirm-action"));

    await waitFor(() => {
      expect(testState.deleteArtifactMutateAsync).toHaveBeenCalledWith(
        confirmedRootSpecDelete("spec-c"),
      );
    });

    // Exactly ONE route write for the whole batch - a per-item loop through
    // `prepareCloseCanvasTabFocusTarget` would fire 3 times and let an
    // intermediate iteration's fallback (itself also being deleted) leak
    // into history.
    expect(testState.navigateNested).toHaveBeenCalledTimes(1);
    expect(testState.navigateNested).toHaveBeenCalledWith(
      EPIC_ID,
      TAB_ID,
      expect.any(Function),
      "user",
    );
    // All 3 deleted tabs are gone; only the untouched 4th tile (D) survives,
    // and the single prepared target - read from real post-batch canvas
    // state via `getCurrentNestedFocusTarget`, not a per-item fallback -
    // must point at that survivor, never at a deleted id.
    const finalCanvas = testState.canvasByTabId[TAB_ID];
    expect(finalCanvas.tilesByInstanceId["tab-a"]).toBeUndefined();
    expect(finalCanvas.tilesByInstanceId["tab-b"]).toBeUndefined();
    expect(finalCanvas.tilesByInstanceId["tab-c"]).toBeUndefined();
    expect(finalCanvas.tilesByInstanceId["tab-d"]).toBeDefined();
    expect(testState.navigateNested.mock.results[0]?.value).toEqual({
      paneId: "pane-1",
      tileInstanceId: "tab-d",
    });
  });

  it("batches bulk delete of only inactive open tabs into one navigateNested call whose target is the unchanged active tile", async () => {
    seedArtifactPair();
    testState.canvasByTabId[TAB_ID] = buildCanvasWithTiles(
      [
        { instanceId: "tab-d", contentId: "spec-d", name: "D" },
        { instanceId: "tab-b", contentId: "spec-b", name: "B" },
        { instanceId: "tab-c", contentId: "spec-c", name: "C" },
      ],
      "tab-d",
    );

    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "Select artifacts" }));
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    fireEvent.click(
      screen.getByTestId("epic-sidebar-delete-selected-artifacts"),
    );
    fireEvent.click(screen.getByTestId("confirm-action"));

    await waitFor(() => {
      expect(testState.deleteArtifactMutateAsync).toHaveBeenCalledWith(
        confirmedRootSpecDelete("spec-c"),
      );
    });

    expect(testState.navigateNested).toHaveBeenCalledTimes(1);
    // Neither closed tab was active, so the post-batch current focus equals
    // what it already was - the boundary still fires once (closes did
    // happen), and this unchanged target is what lets the real
    // `navigateNestedFocus` duplicate-suppression turn it into a no-op
    // route write; the sidebar code must not special-case this itself.
    expect(testState.navigateNested.mock.results[0]?.value).toEqual({
      paneId: "pane-1",
      tileInstanceId: "tab-d",
    });
    const finalCanvas = testState.canvasByTabId[TAB_ID];
    expect(finalCanvas.tilesByInstanceId["tab-b"]).toBeUndefined();
    expect(finalCanvas.tilesByInstanceId["tab-c"]).toBeUndefined();
    expect(finalCanvas.tilesByInstanceId["tab-d"]).toBeDefined();
    expect(
      finalCanvas.root?.kind === "pane" ? finalCanvas.root.activeTabId : null,
    ).toBe("tab-d");
  });
});

function confirmedRootSpecDelete(artifactId: string) {
  return {
    epicId: EPIC_ID,
    artifactId,
    confirmedWitness: {
      kind: "delete-artifact",
      taskId: EPIC_ID,
      artifact: { id: artifactId, kind: "spec", createdAt: 1 },
      parentId: null,
      descendants: [],
    },
  };
}

function seedSingleArtifact(): void {
  const specRoot = treeNode("spec-root", null, "Root spec", "spec");
  testState.tree = {
    rootIds: ["spec-root"],
    childrenByParent: {},
    nodeById: { "spec-root": specRoot },
  };
  testState.records = [recordFromNode(specRoot)];
}

function seedArtifactTriple(): void {
  const nodes = [
    treeNode("spec-a", null, "A", "spec"),
    treeNode("spec-b", null, "B", "spec"),
    treeNode("spec-c", null, "C", "spec"),
  ];
  testState.tree = {
    rootIds: nodes.map((node) => node.id),
    childrenByParent: {},
    nodeById: Object.fromEntries(nodes.map((node) => [node.id, node])),
  };
  testState.records = nodes.map(recordFromNode);
}

function seedArtifactPair(): void {
  const nodes = [
    treeNode("spec-b", null, "B", "spec"),
    treeNode("spec-c", null, "C", "spec"),
  ];
  testState.tree = {
    rootIds: nodes.map((node) => node.id),
    childrenByParent: {},
    nodeById: Object.fromEntries(nodes.map((node) => [node.id, node])),
  };
  testState.records = nodes.map(recordFromNode);
}

interface CanvasTileFixture {
  readonly instanceId: string;
  readonly contentId: string;
  readonly name: string;
}

/** Builds a real single-pane `EpicCanvasState` (all `tiles` in one pane) so
 * `closeTab` / `getCurrentNestedFocusTarget` (both real, unmocked production
 * code) compute genuine results against it. */
function buildCanvasWithTiles(
  tiles: ReadonlyArray<CanvasTileFixture>,
  activeInstanceId: string,
): EpicCanvasState {
  return {
    root: {
      kind: "pane",
      id: "pane-1",
      tabInstanceIds: tiles.map((tile) => tile.instanceId),
      activeTabId: activeInstanceId,
      previewTabId: null,
      activationHistory: [],
    },
    activePaneId: "pane-1",
    tilesByInstanceId: Object.fromEntries(
      tiles.map((tile) => [
        tile.instanceId,
        {
          id: tile.contentId,
          instanceId: tile.instanceId,
          type: "spec",
          name: tile.name,
          hostId: "host-1",
        },
      ]),
    ),
    sizesByGroupId: {},
  };
}

function treeNode(
  id: string,
  parentId: string | null,
  title: string,
  type: TestTreeNode["type"],
): TestTreeNode {
  return {
    id,
    parentId,
    title,
    type,
    status: null,
    createdAt: 1,
    updatedAt: 2,
  };
}

function recordFromNode(node: TestTreeNode): TestRecord {
  return {
    id: node.id,
    parentId: node.parentId,
    name: node.title,
    type: node.type,
    status: node.status,
    hostId: "host-1",
  };
}
