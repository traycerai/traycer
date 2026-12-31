import {
  act,
  cleanup,
  fireEvent,
  render as renderBare,
  type RenderResult,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LayoutSnapshot } from "@/lib/layout/layout-snapshot";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Rail tooltips are HoverCards: with motion left on, closing one keeps its
// content mounted (opacity 0) through a real requestAnimationFrame-driven
// exit, which the suppression test below is not about (hover-card.test.tsx's
// own precedent for this same mock).
vi.mock("@/lib/animation/use-motion-enabled", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/animation/use-motion-enabled")>();
  return {
    ...actual,
    useMotionEnabled: () => false,
    useMotionPreference: () => false,
  };
});
import {
  EpicLeftPanelHost,
  EpicLeftPanelLoadingHost,
} from "@/components/epic-canvas/sidebar/epic-sidebar";
import { EpicLeftPanelRail } from "@/components/epic-canvas/sidebar/epic-sidebar-rail";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import type {
  EpicCanvasDropPreview,
  EpicCanvasLeftPanelRailDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { type PanelVisibilityOverrideById } from "@/lib/left-panel-ids";
import {
  applyRail,
  currentLayoutArrangement,
  setRailVisibilityOverride,
} from "@/lib/layout/rail-view";
import {
  DEFAULT_RAIL,
  panelVisibilityOverridesFromValues,
  railStackId,
} from "@/lib/layout/rail";
import {
  moveRailPanelBeside,
  stackRailPanels,
  unstackRail,
} from "@/lib/layout/layout-arrangement";
import { effectiveLayoutValues } from "@/lib/layout/layout-presets";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { BrowserCatalogContext } from "@/components/epic-canvas/renderers/browser-catalog-context";
import {
  prPresenceScopeKey,
  usePrPresenceStore,
} from "@/stores/epics/pr-presence-store";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import { SidebarProvider } from "@/components/ui/sidebar";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { useSidebarRailWidthStore } from "@/stores/epics/sidebar-rail-width-store";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { commentThreadWireSchema } from "@traycer/protocol/host/epic/unary-schemas";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  AttentionContext,
  orderAttention,
  type AttentionItem,
} from "@/components/task-bots/task-panel/task-attention";
import {
  epicCommentThreadRecordSchema,
  type EpicCommentThreadRecord,
} from "@traycer/protocol/host/epic/state-subscribe";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  laneTask,
  NO_LANE_STATE_CHANGES,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const BROWSERS_SIMULATORS_STACK_ID = railStackId([
  "railBrowsers",
  "railSimulators",
]);

interface CapturedDroppableInput {
  readonly id: string;
  readonly data: unknown;
}

interface TestState {
  droppableInputs: CapturedDroppableInput[];
  draggableInputs: CapturedDroppableInput[];
  activeArtifactId: string | null;
  activeArtifact:
    | { readonly kind: "spec" }
    | { readonly kind: "spec"; readonly title: string }
    | {
        readonly kind: "file";
        readonly title: string;
        readonly relativePath: string;
        readonly object: { readonly mediaType: string };
      }
    | null;
}

const testState = vi.hoisted<TestState>(() => ({
  droppableInputs: [],
  draggableInputs: [],
  activeArtifactId: null,
  activeArtifact: null,
}));

const browserPanelState = vi.hoisted(() => ({
  value: {
    lifecycle: "live" as const,
    items: [],
    errorMessage: null,
    retry: vi.fn(),
    closeTab: vi.fn(() => Promise.resolve()),
  },
}));

const browserCanvasState = vi.hoisted(() => ({
  prepareOpenTileInTabFocusTarget: vi.fn(),
  prepareSetActiveTileTabFocusTarget: vi.fn(),
}));

const tileNavigationMocks = vi.hoisted(() => ({
  openTile: vi.fn(),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => tileNavigationMocks,
}));

vi.mock("@dnd-kit/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@dnd-kit/core")>();
  return {
    ...actual,
    useDroppable: (input: CapturedDroppableInput) => {
      testState.droppableInputs.push(input);
      return {
        setNodeRef: () => undefined,
        isOver: false,
      };
    },
    useDraggable: (input: CapturedDroppableInput) => {
      testState.draggableInputs.push(input);
      return {
        setNodeRef: () => undefined,
        listeners: undefined,
        attributes: {},
        isDragging: false,
      };
    },
  };
});

vi.mock("@/stores/epics/canvas/store", () => ({
  useActiveEpicArtifactId: () => testState.activeArtifactId,
  useActiveEpicArtifactRef: () =>
    testState.activeArtifactId === null
      ? null
      : { id: testState.activeArtifactId, type: "spec" },
  useEpicCanvasStore: (
    selector: (state: typeof browserCanvasState) => unknown,
  ) => selector(browserCanvasState),
  findOpenArtifactInTab: () => null,
  useIsActiveTile: () => false,
}));

vi.mock(
  "@/components/epic-canvas/renderers/browser-sessions-context",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/epic-canvas/renderers/browser-sessions-context")
      >();
    return {
      ...actual,
      useBrowserSessionsContext: () => browserPanelState.value,
    };
  },
);
vi.mock("@/components/epic-canvas/renderers/browser-sessions-provider", () => ({
  BrowserSessionsHostProvider: (props: { readonly children: ReactNode }) =>
    props.children,
  BrowserSessionsHostBoundary: (props: { readonly children: ReactNode }) =>
    props.children,
}));

vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation:
    () => (_epicId: string, _tabId: string, prepare: () => unknown) =>
      prepare(),
}));

vi.mock("@/components/epic-canvas/sidebar/epic-terminal-sidebar", () => ({
  TerminalsPanelActions: () => null,
  TerminalsPanelBody: () => <div data-testid="epic-test-terminals-body" />,
}));

vi.mock("@/components/epic-canvas/pr/pr-panel-body", () => ({
  PrPanelBody: () => <div data-testid="epic-test-pr-body" />,
}));
vi.mock("@/components/epic-canvas/git-diff/git-diff-panel-body-live", () => ({
  GitDiffPanelBodyLive: () => <div data-testid="epic-test-git-diff-body" />,
}));

vi.mock("@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree", () => ({
  ArtifactTreePanelBody: () => null,
  EmptyArtifacts: () => null,
}));

// The list has suites of its own; here it only has to be the panel showing.
vi.mock("@/components/comments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/comments")>()),
  CommentSidebarPanel: () => <div data-testid="epic-test-comments-body" />,
}));

vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicArtifact: () => testState.activeArtifact,
  useChatById: () => null,
  useEpicChatRecords: () => [],
  useEpicArtifactRecords: () => [],
  useAncestorIds: () => [],
  useRootIds: () => [],
  useEpicPermissionRole: () => "owner",
  useEpicConnectionStatus: () => "open",
  useEpicShown: () => true,
}));

// The rail and panel hosts read PR presence under the CANVAS host - the Epic
// session's - which is the key `pr-panel-body.tsx` records it under. This
// suite used to seed the app-wide read instead; after the readers were
// re-pointed that mock would have been stranded (installed, never read) and
// the PR rail item would have silently vanished from every assertion below,
// which is exactly the producer/consumer split the re-point fixed.
const canvasHostState = vi.hoisted(() => ({ id: "epic-sidebar-host" }));
vi.mock("@/components/epic-canvas/hooks/use-canvas-host-id", () => ({
  useCanvasHostId: () => canvasHostState.id,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostDirectoryEntryForHostId: () => ({ label: "Test host" }),
  useHostClientForHostId: () => null,
}));

// This suite keeps the real browser picker and panel mounted, but host-list
// discovery belongs to its own hook tests. A resolved empty answer avoids
// pulling the runner-host provider into these sidebar mechanics fixtures.
const hostOptionsState = vi.hoisted(() => ({ retryLists: vi.fn() }));
vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () => ({
    hosts: [],
    isLoading: false,
    directoryResolved: true,
    directoryFailed: false,
    listsResolved: true,
    listsFailed: false,
    retryLists: hostOptionsState.retryLists,
    nowMs: 0,
  }),
}));

// Picker host actions have their own provider and hook coverage. Keep the real
// picker mounted here, but replace only the action boundary the sidebar never
// invokes so this panel-mechanics fixture does not need a HostRuntimeProvider.
const browserCatalogActionsState = vi.hoisted(() => ({
  withOwner: vi.fn(),
}));
vi.mock("@/hooks/browser/use-browser-catalog-actions", () => ({
  useBrowserCatalogActions: () => browserCatalogActionsState,
}));

// The Mobile simulators panel's availability reads the local host's
// `simulator.status` and the task catalog; this suite is about the panels'
// mechanics, so neither input is present.
vi.mock(
  "@/components/epic-canvas/sidebar/use-simulator-panel-availability",
  () => ({
    useSimulatorPanelAvailability: () => ({
      localHostRunsSimulators: false,
      hasSimulatorRecords: false,
    }),
  }),
);

const assistant = vi.hoisted(() => ({ task: false }));
vi.mock("@/hooks/epic/use-is-assistant-task", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-is-assistant-task")
  >()),
  useIsAssistantTask: (epicId: string | null) =>
    assistant.task && epicId === EPIC_ID,
}));

const EPIC_ID = "epic-sidebar-test";
const TAB_ID = "epic-sidebar-tab";
const OTHER_HOST_ID = "epic-sidebar-other-host";

// One client for the file's lifetime - a fresh one per render strands
// observers on the old one.
const testQueryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, gcTime: 0 },
    mutations: { retry: false },
  },
});
const HOST_ID = "epic-sidebar-host";

/** The rail reads comment threads over a query, so each case needs a client. */
function render(ui: ReactNode): RenderResult {
  return renderBare(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={testQueryClient}>
        {children}
      </QueryClientProvider>
    ),
  });
}

/**
 * The layout the rail cases are written against: every panel listed, with
 * Bots stacked on Artifacts and Browsers on Simulators. Git Diff and Pull
 * Requests stand alone, and File Tree is shown.
 */
const RAIL_CASES_LAYOUT: LayoutSnapshot = {
  ...DEFAULT_LAYOUT_SNAPSHOT,
  overrides: {
    ...DEFAULT_LAYOUT_SNAPSHOT.overrides,
    railFileTree: { shown: "shown" },
  },
  arrangement: {
    ...DEFAULT_LAYOUT_SNAPSHOT.arrangement,
    rail: DEFAULT_LAYOUT_SNAPSHOT.arrangement.rail.filter(
      (entry) => entry.id !== "stack:railGitDiff+railPullRequests",
    ),
  },
};

function resetLeftPanelStore(): void {
  window.localStorage.clear();
  canvasHostState.id = HOST_ID;
  useSurfaceHostSelectionStore.setState({ selections: {} });
  useLayoutStore.setState({ ...RAIL_CASES_LAYOUT });
  useLeftPanelStore.setState({
    activePanelIdByTabId: {},
    mainCollapsedByTabId: {},
    panelSectionCollapsedByPanelId: {},
    panelSectionWeightsByPanelId: {},
    commentsPanelRevealedByTabId: {},
    localRootCreatePendingByEpicPanel: {},
    acknowledgedRootCreatePendingByEpicPanel: {},
  });
}

/** The rail's show/hide, which lives in the layout store now (one region each). */
function visibilityOverrides(): PanelVisibilityOverrideById {
  const state = useLayoutStore.getState();
  return panelVisibilityOverridesFromValues(
    effectiveLayoutValues(state.basePreset, state.overrides),
  );
}

/**
 * The Pull Requests panel is presence-gated, so the rail only carries its icon
 * once this epic has observed a PR. Rail-geometry tests want the full default
 * complement of panels, so they seed presence; the gate itself is covered
 * separately below.
 */
function setPullRequestPresenceForHost(
  hostId: string,
  hasPullRequests: boolean,
): void {
  usePrPresenceStore.setState({
    hasItemsByScopeKey: hasPullRequests
      ? { [prPresenceScopeKey(hostId, EPIC_ID)]: true }
      : {},
  });
}

function setPullRequestPresence(hasPullRequests: boolean): void {
  setPullRequestPresenceForHost(HOST_ID, hasPullRequests);
}

function resetDndStore(): void {
  useEpicDndStore.getState().dragEnded();
}

function setRailDragState(
  source: EpicCanvasLeftPanelRailDragData,
  preview: EpicCanvasDropPreview,
): void {
  useEpicDndStore.setState({ activeSource: source, dropPreview: preview });
}

function resetTestState(): void {
  testState.droppableInputs = [];
  testState.draggableInputs = [];
  testState.activeArtifactId = null;
  testState.activeArtifact = null;
  tileNavigationMocks.openTile.mockClear();
}

describe("<EpicLeftPanelRail />", () => {
  beforeEach(() => {
    useLayoutEditorStore.getState().endSession();
    resetLeftPanelStore();
    resetDndStore();
    resetTestState();
    setPullRequestPresence(true);
  });

  afterEach(() => {
    assistant.task = false;
    cleanup();
    resetLeftPanelStore();
    resetDndStore();
    resetTestState();
    setPullRequestPresence(false);
  });

  function renderRailWithAttention(items: AttentionItem[]): void {
    render(
      <AttentionContext.Provider
        value={{
          counts: { "needs-you": 0, failed: 0, unread: 0 },
          filter: [],
          setFilter: () => {},
          items: orderAttention(items),
          chats: new Map(),
          open: () => {},
        }}
      >
        <EpicLeftPanelRail
          epicId={EPIC_ID}
          tabId={TAB_ID}
          orientation="vertical"
        />
      </AttentionContext.Provider>,
    );
  }

  function stackArtifactsAboveBots(): void {
    act(() => {
      applyRail(
        stackRailPanels(
          unstackRail(
            currentLayoutArrangement(),
            railStackId(["railBots", "railArtifacts"]),
          ),
          "bots",
          "artifacts",
          "panel",
        ).rail,
      );
    });
  }

  function unstackBotsAndArtifacts(): void {
    act(() => {
      applyRail(
        unstackRail(
          currentLayoutArrangement(),
          railStackId(["railBots", "railArtifacts"]),
        ).rail,
      );
    });
  }

  function expectDot(
    panelId: string,
    tone: "warning" | "destructive" | "info",
  ): void {
    expect(
      screen
        .getByTestId(`epic-rail-${panelId}`)
        .querySelector("span[aria-hidden]")?.className,
    ).toContain(`bg-${tone}`);
  }

  it("lights an Artifacts-over-Bots stack for a chat that needs you", () => {
    stackArtifactsAboveBots();
    renderRailWithAttention([
      { id: "chat-needs-you", kind: "chat", tone: "needs-you", updatedAt: 1 },
    ]);

    expectDot("artifacts", "warning");
  });

  it("uses the highest-priority item across an Artifacts-over-Bots stack", () => {
    stackArtifactsAboveBots();
    renderRailWithAttention([
      { id: "artifact-unread", kind: "artifact", tone: "unread", updatedAt: 2 },
      { id: "chat-failed", kind: "chat", tone: "failed", updatedAt: 1 },
    ]);

    expectDot("artifacts", "destructive");
  });

  it("lights an Artifacts-over-Bots stack for an unread artifact", () => {
    stackArtifactsAboveBots();
    renderRailWithAttention([
      { id: "artifact-unread", kind: "artifact", tone: "unread", updatedAt: 2 },
    ]);

    expectDot("artifacts", "info");
  });

  it("keeps a terminal attention dot on the lone Terminals icon", () => {
    stackArtifactsAboveBots();
    renderRailWithAttention([
      { id: "terminal-failed", kind: "terminal", tone: "failed", updatedAt: 1 },
    ]);

    expect(
      screen
        .getByTestId("epic-rail-artifacts")
        .querySelector("span[aria-hidden]"),
    ).toBeNull();
    expectDot("terminals", "destructive");
  });

  it("lights Bots alone when Bots and Artifacts are not stacked", () => {
    unstackBotsAndArtifacts();
    renderRailWithAttention([
      { id: "chat-needs-you", kind: "chat", tone: "needs-you", updatedAt: 1 },
    ]);

    expectDot("bots", "warning");
    expect(
      screen
        .getByTestId("epic-rail-artifacts")
        .querySelector("span[aria-hidden]"),
    ).toBeNull();
  });

  it("does not open the graph when another rail entry is activated", () => {
    render(
      <EpicLeftPanelRail
        epicId={EPIC_ID}
        tabId={TAB_ID}
        orientation="vertical"
      />,
    );

    fireEvent.click(screen.getByTestId("epic-rail-terminals"));

    expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();
  });

  it("renders default registry panels and registers rail icon and background drop targets", () => {
    render(
      <EpicLeftPanelRail
        epicId={EPIC_ID}
        tabId={TAB_ID}
        orientation="vertical"
      />,
    );

    // Bots and Artifacts, and Browsers and Simulators, draw as group icons.
    // Terminals has its own button.
    expect(screen.getByTestId("epic-rail-bots")).not.toBeNull();
    expect(screen.queryByTestId("epic-rail-artifacts")).toBeNull();
    expect(screen.getByTestId("epic-rail-terminals")).not.toBeNull();
    expect(screen.getByTestId("epic-rail-browsers")).not.toBeNull();
    expect(screen.queryByTestId("epic-rail-threads")).toBeNull();
    expect(screen.getByTestId("epic-rail-git-diff")).not.toBeNull();
    expect(screen.getByTestId("epic-rail-pull-requests")).not.toBeNull();
    expect(screen.getByTestId("epic-rail-file-tree")).not.toBeNull();
    expect(screen.getByTestId("epic-rail-sharing")).not.toBeNull();
    expect(screen.queryByTestId("epic-rail-comments")).toBeNull();

    expect(
      testState.droppableInputs.find(
        (input) =>
          input.id === `left-panel-rail-list-target:${EPIC_ID}:pane:${TAB_ID}`,
      ),
    ).not.toBeUndefined();
    expect(
      testState.droppableInputs.find(
        (input) => input.id === `left-panel-rail-target:bots:pane:${TAB_ID}`,
      ),
    ).not.toBeUndefined();
  });

  it("draws the shipped rail stacks and new panel tiles, with File Tree off and no dividers", () => {
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
    // "Every panel available": comments needs its own reveal + a commentable
    // artifact, same as `revealCommentsPanel` below.
    testState.activeArtifactId = "artifact-1";
    testState.activeArtifact = { kind: "spec" };
    useLeftPanelStore.getState().revealCommentsPanel(TAB_ID);

    render(
      <EpicLeftPanelRail
        epicId={EPIC_ID}
        tabId={TAB_ID}
        orientation="vertical"
      />,
    );

    const rail = screen.getByTestId("epic-sidebar-rail");
    // Simulators is unavailable here, so Browsers stands alone. Terminals
    // has its own icon, and Bots and Git Diff each draw as a stack.
    expect(
      Array.from(rail.children).map((child) =>
        child.getAttribute("data-testid"),
      ),
    ).toEqual([
      "epic-rail-stack",
      "epic-rail-terminals",
      "epic-rail-browsers",
      "epic-rail-stack",
      "epic-rail-sharing",
      "epic-rail-comments",
    ]);
    // The shipped rail (`DEFAULT_RAIL`) carries no divider entries - the
    // rail's own `gap-1` is the only spacing between icons, and no button
    // adds a margin of its own on top of it.
    expect(screen.queryAllByTestId("epic-rail-divider")).toHaveLength(0);
    expect(rail.className).toContain("gap-1");
    for (const child of Array.from(rail.children)) {
      expect(child.className).not.toMatch(/\bm[xytrbl]?-\d/);
    }
    // The first capsule holds Bots and Artifacts and draws one button.
    expect(
      screen
        .getAllByTestId("epic-rail-stack")
        .map((capsule) => capsule.getAttribute("data-rail-stack")),
    ).toEqual([
      "stack:railBots+railArtifacts",
      "stack:railGitDiff+railPullRequests",
    ]);
    const stack = screen.getAllByTestId("epic-rail-stack")[0];
    expect(
      Array.from(stack.querySelectorAll("button")).map((button) =>
        button.getAttribute("data-testid"),
      ),
    ).toEqual(["epic-rail-bots"]);
    expect(screen.queryByTestId("epic-rail-artifacts")).toBeNull();
    // The group's button carries every member's name (G3), not just the top
    // panel's own title.
    expect(
      screen.getByTestId("epic-rail-bots").getAttribute("aria-label"),
    ).toBe("Bots · Artifacts");
  });

  it("labels and lights the visible members of the Browsers stack (L-181)", () => {
    // Mobile simulators draws only where a machine runs one or the task holds
    // one, and this suite has neither, so pin it shown on the rail.
    useLayoutStore.getState().setRegionValues("railSimulators", {
      shown: "shown",
    });
    useLeftPanelStore.getState().setActivePanelId(TAB_ID, "simulators");
    useLayoutEditorStore.getState().beginSession({
      entry: "pointer",
      source: "direct_ui",
      startedAt: 0,
      origin: { kind: "tab" },
    });

    render(
      <EpicLeftPanelRail
        epicId={EPIC_ID}
        tabId={TAB_ID}
        orientation="vertical"
      />,
    );

    expect(screen.queryAllByTestId("epic-rail-stack")).toHaveLength(2);
    const stack = screen
      .getAllByTestId("epic-rail-stack")
      .find(
        (candidate) =>
          candidate.getAttribute("data-rail-stack") ===
          "stack:railBrowsers+railSimulators",
      );
    if (stack === undefined) throw new Error("Browsers stack not rendered");
    expect(stack.getAttribute("data-rail-stack")).toBe(
      "stack:railBrowsers+railSimulators",
    );
    expect(
      Array.from(stack.querySelectorAll("button")).map((button) =>
        button.getAttribute("data-testid"),
      ),
    ).toEqual(["epic-rail-browsers"]);
    expect(
      screen.getByTestId("epic-rail-browsers").getAttribute("aria-label"),
    ).toBe("Browsers · Mobile simulators");
    // Lit for Simulators - a non-top member - being the displayed panel.
    expect(
      screen.getByTestId("epic-rail-browsers").getAttribute("aria-current"),
    ).toBe("true");
    // The count badge draws only while the editor is customizing this rail.
    expect(
      stack.querySelector('[data-testid="epic-rail-stack-count"]')?.textContent,
    ).toBe("2");

    useLayoutEditorStore.getState().endSession();
  });

  // A stack's one icon answers a click as a lone panel's would: open the
  // stack when it is not showing, collapse the column when it is.
  it("opens its top panel's icon when neither member is showing", () => {
    useLeftPanelStore.getState().setActivePanelId(TAB_ID, "terminals");
    render(
      <EpicLeftPanelRail
        epicId={EPIC_ID}
        tabId={TAB_ID}
        orientation="vertical"
      />,
    );

    fireEvent.click(screen.getByTestId("epic-rail-bots"));

    expect(useLeftPanelStore.getState().getActivePanelId(TAB_ID)).toBe("bots");
  });

  it("collapses the column when only a member that is NOT displayed is collapsed", () => {
    // Bots is displayed and open; Artifacts, collapsed, is a choice the
    // column already shows. The click used to re-open Artifacts (and make it
    // active) instead, one collapsed section per click, so the column
    // collapsed only once none was left.
    useLeftPanelStore.getState().togglePanelSectionCollapsed("artifacts");
    render(
      <EpicLeftPanelRail
        epicId={EPIC_ID}
        tabId={TAB_ID}
        orientation="vertical"
      />,
    );

    fireEvent.click(screen.getByTestId("epic-rail-bots"));

    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(true);
    expect(useLeftPanelStore.getState().getActivePanelId(TAB_ID)).toBe("bots");
    expect(
      useLeftPanelStore.getState().panelSectionCollapsedByPanelId.artifacts,
    ).toBe(true);
  });

  it("namespaces duplicate Epic rail registrations by view tab", () => {
    render(
      <>
        <EpicLeftPanelRail
          epicId={EPIC_ID}
          tabId="pane-a"
          orientation="vertical"
        />
        <EpicLeftPanelRail
          epicId={EPIC_ID}
          tabId="pane-b"
          orientation="vertical"
        />
      </>,
    );

    const ids = [
      ...testState.droppableInputs.map((input) => input.id),
      ...testState.draggableInputs.map((input) => input.id),
    ];
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.some((id) => id.endsWith(":pane:pane-a"))).toBe(true);
    expect(ids.some((id) => id.endsWith(":pane:pane-b"))).toBe(true);
  });

  it("switches inactive rail icons and toggles collapse on the active panel", () => {
    useLeftPanelStore.getState().setMainCollapsed(TAB_ID, true);
    render(
      <EpicLeftPanelRail
        epicId={EPIC_ID}
        tabId={TAB_ID}
        orientation="vertical"
      />,
    );

    fireEvent.click(screen.getByTestId("epic-rail-terminals"));

    expect(useLeftPanelStore.getState().getActivePanelId(TAB_ID)).toBe(
      "terminals",
    );
    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(false);

    fireEvent.click(screen.getByTestId("epic-rail-terminals"));

    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(true);
  });

  it("collapses on a click of the LIT icon, even when the active panel is hidden (R5R-09)", () => {
    // The rail lights whatever the body fell back to, so the click handler has
    // to compare against THAT and not against `activePanelId`. It used to take
    // the "switch panels" branch here, so the first click did nothing visible
    // and only the second collapsed the column.
    useLeftPanelStore.getState().setActivePanelId(TAB_ID, "sharing");
    act(() => {
      setRailVisibilityOverride("sharing", false);
    });
    render(
      <EpicLeftPanelRail
        epicId={EPIC_ID}
        tabId={TAB_ID}
        orientation="vertical"
      />,
    );

    // Sharing is hidden, so the body and rail fall back to the Bots stack.
    expect(screen.queryByTestId("epic-rail-sharing")).toBeNull();
    expect(
      screen.getByTestId("epic-rail-bots").getAttribute("aria-current"),
    ).toBe("true");

    fireEvent.click(screen.getByTestId("epic-rail-bots"));

    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(true);
  });

  it("uses a bottom indicator instead of a filled tile for the active horizontal rail icon", () => {
    render(
      <EpicLeftPanelRail
        epicId={EPIC_ID}
        tabId={TAB_ID}
        orientation="horizontal"
      />,
    );

    const activeRailButton = screen.getByTestId("epic-rail-bots");

    expect(activeRailButton.className).toContain("hover:bg-transparent");
    expect(activeRailButton.className).not.toContain("bg-accent");
    expect(activeRailButton.innerHTML).toContain("bottom-0");
  });

  it("renders comments only after reveal with an active commentable artifact", () => {
    testState.activeArtifactId = "artifact-1";
    testState.activeArtifact = { kind: "spec" };
    useLeftPanelStore.getState().revealCommentsPanel(TAB_ID);

    render(
      <EpicLeftPanelRail
        epicId={EPIC_ID}
        tabId={TAB_ID}
        orientation="vertical"
      />,
    );

    expect(screen.getByTestId("epic-rail-comments")).not.toBeNull();
  });

  it("shows the rail drop slot for a section-origin drop on rail background", () => {
    setRailDragState(
      {
        kind: "left-panel-rail-item",
        viewTabId: TAB_ID,
        panelId: "artifacts",
        origin: "panel-section",
      },
      { kind: "left-panel-rail-list", viewTabId: TAB_ID },
    );

    render(
      <EpicLeftPanelRail
        epicId={EPIC_ID}
        tabId={TAB_ID}
        orientation="vertical"
      />,
    );

    expect(screen.getByTestId("epic-rail-panel-drop-slot")).not.toBeNull();
    expect(
      screen
        .getByTestId("epic-sidebar-rail")
        .lastElementChild?.getAttribute("data-testid"),
    ).toBe("epic-rail-panel-drop-slot");
  });

  it("renders one canonical rail boundary for equivalent before and after drops", () => {
    setRailDragState(
      {
        kind: "left-panel-rail-item",
        viewTabId: TAB_ID,
        panelId: "sharing",
        origin: "rail",
      },
      {
        kind: "left-panel-rail",
        viewTabId: TAB_ID,
        panelId: "terminals",
        position: "after",
      },
    );

    render(
      <EpicLeftPanelRail
        epicId={EPIC_ID}
        tabId={TAB_ID}
        orientation="vertical"
      />,
    );

    expect(screen.getAllByTestId("epic-rail-panel-drop-line")).toHaveLength(1);
    expect(screen.queryByTestId("epic-rail-panel-drop-slot")).toBeNull();
    // The boundary follows Terminals, with Browsers and Git Diff after it.
    expect(
      Array.from(screen.getByTestId("epic-sidebar-rail").children).map(
        (element) => element.getAttribute("data-testid"),
      ),
    ).toEqual([
      "epic-rail-stack",
      "epic-rail-terminals",
      "epic-rail-panel-drop-line",
      "epic-rail-browsers",
      "epic-rail-git-diff",
      "epic-rail-pull-requests",
      "epic-rail-file-tree",
      "epic-rail-sharing",
    ]);
  });

  it("rings the combine target with the primary ring, not the old accent fill", () => {
    render(
      <EpicLeftPanelRail
        epicId={EPIC_ID}
        tabId={TAB_ID}
        orientation="vertical"
      />,
    );

    act(() => {
      useEpicDndStore.getState().canvasDragStarted(
        {
          kind: "left-panel-rail-item",
          viewTabId: TAB_ID,
          panelId: "sharing",
          origin: "rail",
        },
        null,
      );
      useEpicDndStore.getState().dropPreviewChanged({
        kind: "left-panel-rail",
        viewTabId: TAB_ID,
        panelId: "git-diff",
        position: "combine",
      });
    });

    const target = screen.getByTestId("epic-rail-git-diff");
    expect(target.className).toContain("ring-primary");
    expect(target.className.split(/\s+/)).not.toContain("bg-accent");
    expect(screen.getByTestId("epic-rail-terminals").className).not.toContain(
      "ring-primary",
    );
    expect(screen.getByTestId("epic-rail-sharing").className).not.toContain(
      "ring-primary",
    );

    act(() => {
      useEpicDndStore.getState().dropPreviewChanged({
        kind: "left-panel-rail",
        viewTabId: TAB_ID,
        panelId: "git-diff",
        position: "before",
      });
    });

    expect(screen.getByTestId("epic-rail-git-diff").className).not.toContain(
      "ring-primary",
    );
  });

  it("suppresses every rail tooltip while any drag is in flight, not just the source's own", () => {
    // Real timers: closing a HoverCard unmounts its content on a real
    // `setTimeout` once its (possibly zero-length) exit transition ends, so
    // the suppressed tooltip below needs one flushed to leave the DOM.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(
        <EpicLeftPanelRail
          epicId={EPIC_ID}
          tabId={TAB_ID}
          orientation="vertical"
        />,
      );
      const terminalsButton = screen.getByTestId("epic-rail-terminals");

      fireEvent.focus(terminalsButton);
      expect(screen.getByRole("tooltip")).toBeTruthy();

      // "sharing" is the drag source, not "terminals" - which stays focused
      // throughout. The fix disables every rail tooltip for the duration of
      // ANY drag, not only the source icon's, so this already-open tooltip
      // is suppressed too.
      act(() => {
        useEpicDndStore.getState().canvasDragStarted(
          {
            kind: "left-panel-rail-item",
            viewTabId: TAB_ID,
            panelId: "sharing",
            origin: "rail",
          },
          null,
        );
      });
      act(() => {
        vi.advanceTimersByTime(0);
      });
      expect(screen.queryByRole("tooltip")).toBeNull();

      act(() => {
        useEpicDndStore.getState().dragEnded();
      });
      fireEvent.focus(terminalsButton);
      expect(screen.getByRole("tooltip")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("hands a rail label to the neighbouring icon's at once: the rail's icons share one HoverCardGroup", () => {
    // The rail is its own group (`epic-sidebar-rail.tsx`): the first label waits
    // for intent and the next icon's replaces it with no wait, so a sweep along
    // the rail reads one icon after another rather than a delay per icon.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(
        <EpicLeftPanelRail
          epicId={EPIC_ID}
          tabId={TAB_ID}
          orientation="vertical"
        />,
      );
      const first = screen.getByTestId("epic-rail-terminals");
      const neighbour = screen.getByTestId("epic-rail-sharing");
      const settle = (ms: number) => {
        act(() => {
          vi.advanceTimersByTime(ms);
        });
      };
      const labels = (): ReadonlyArray<string> =>
        [...document.querySelectorAll('[data-slot="hover-card-content"]')].map(
          (label) => label.textContent,
        );

      fireEvent.pointerEnter(first, { pointerType: "mouse" });
      fireEvent.mouseEnter(first);
      settle(499);
      expect(labels()).toEqual([]);
      settle(1);
      expect(labels()).toEqual([first.getAttribute("aria-label")]);

      fireEvent.mouseLeave(first);
      fireEvent.pointerEnter(neighbour, { pointerType: "mouse" });
      fireEvent.mouseEnter(neighbour);
      // Two acts: the group closes the label before in an effect the
      // arriving label's own effect sets up, a scheduler task later.
      settle(1);
      settle(1);
      expect(labels()).toEqual([neighbour.getAttribute("aria-label")]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("collapses the column even when the ACTIVE member's own section is collapsed", () => {
    // A stack draws every member at once, so which one is "active" is not on
    // screen; the lit icon toggles the column whatever the sections say
    // (VS Code's rule) and the next click brings the column back as it was.
    useLeftPanelStore.getState().togglePanelSectionCollapsed("bots");
    render(
      <EpicLeftPanelRail
        epicId={EPIC_ID}
        tabId={TAB_ID}
        orientation="vertical"
      />,
    );

    fireEvent.click(screen.getByTestId("epic-rail-bots"));

    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(true);
    expect(
      useLeftPanelStore.getState().panelSectionCollapsedByPanelId.bots,
    ).toBe(true);

    fireEvent.click(screen.getByTestId("epic-rail-bots"));

    expect(useLeftPanelStore.getState().isMainCollapsed(TAB_ID)).toBe(false);
    expect(
      useLeftPanelStore.getState().panelSectionCollapsedByPanelId.bots,
    ).toBe(true);
  });

  it("opens a stack on a member that is already open, changing no section", () => {
    useLeftPanelStore.getState().setActivePanelId(TAB_ID, "artifacts");
    useLeftPanelStore.getState().togglePanelSectionCollapsed("bots");
    render(
      <EpicLeftPanelRail
        epicId={EPIC_ID}
        tabId={TAB_ID}
        orientation="vertical"
      />,
    );

    fireEvent.click(screen.getByTestId("epic-rail-bots"));

    expect(useLeftPanelStore.getState().getActivePanelId(TAB_ID)).toBe(
      "artifacts",
    );
    expect(
      useLeftPanelStore.getState().panelSectionCollapsedByPanelId.bots,
    ).toBe(true);
  });

  /**
   * A divider is a spacer the user adds to the rail (L-155): at rest it draws
   * as the rail's own gap and nothing more, and it becomes a handle only for
   * the rail the user is actually customizing (L-109). The shipped
   * rail carries none, so most of these seed one first.
   */
  describe("dividers", () => {
    function renderRail(paneVisible: boolean) {
      return render(
        <PaneVisibilityContext value={paneVisible}>
          <EpicLeftPanelRail
            epicId={EPIC_ID}
            tabId={TAB_ID}
            orientation="vertical"
          />
        </PaneVisibilityContext>,
      );
    }

    function seedRailWithDivider(): void {
      const rail = currentLayoutArrangement().rail;
      applyRail([
        ...rail.slice(0, 3),
        { kind: "divider", id: "divider:1" },
        ...rail.slice(3),
      ]);
    }

    afterEach(() => {
      useLayoutEditorStore.getState().endSession();
    });

    it("draws an added divider as a plain resting spacer outside a session", () => {
      seedRailWithDivider();

      renderRail(true);

      const dividers = screen.getAllByTestId("epic-rail-divider");
      expect(dividers).toHaveLength(1);
      expect(dividers[0].hasAttribute("data-rail-divider-resting")).toBe(true);
      expect(dividers[0].getAttribute("data-layout-draggable")).toBeNull();
    });

    it("becomes a draggable rail member while this pane is being customized", () => {
      seedRailWithDivider();
      useLayoutEditorStore.getState().beginSession({
        entry: "pointer",
        source: "direct_ui",
        startedAt: 0,
        origin: { kind: "tab" },
      });

      renderRail(true);

      const dividers = screen.getAllByTestId("epic-rail-divider");
      expect(dividers.length).toBeGreaterThan(0);
      for (const element of dividers) {
        expect(element.getAttribute("data-layout-draggable")).toBe("1");
        expect(element.getAttribute("data-layout-group")).toBe("rail");
        expect(element.getAttribute("data-layout-member")).toMatch(/^divider:/);
        expect(element.hasAttribute("data-rail-divider-resting")).toBe(false);
      }
    });

    it("draws no icon when its pane is shown or left, and hands the dividers over during a session", () => {
      seedRailWithDivider();
      const rails = [TAB_ID, "tab-other"].map((tabId) => (
        <EpicLeftPanelRail
          key={tabId}
          epicId={EPIC_ID}
          tabId={tabId}
          orientation="vertical"
        />
      ));
      const showing = (shown: number): ReactNode =>
        rails.map((rail, index) => (
          <PaneVisibilityContext key={rail.key} value={index === shown}>
            {rail}
          </PaneVisibilityContext>
        ));
      /** Per rail: how many of its dividers can be dragged. */
      const draggable = (): number[] =>
        screen
          .getAllByTestId("epic-sidebar-rail")
          .map(
            (rail) => rail.querySelectorAll("[data-layout-draggable]").length,
          );
      const { rerender } = render(showing(0));
      const drawn = testState.draggableInputs.length;
      expect(drawn).toBeGreaterThan(0);

      rerender(showing(1));

      expect(testState.draggableInputs).toHaveLength(drawn);

      act(() => {
        useLayoutEditorStore.getState().beginSession({
          entry: "pointer",
          source: "direct_ui",
          startedAt: 0,
          origin: { kind: "tab" },
        });
      });
      const members = draggable()[1];
      expect(members).toBeGreaterThan(0);
      expect(draggable()).toEqual([0, members]);

      rerender(showing(0));

      expect(draggable()).toEqual([members, 0]);
    });

    it("marks nothing draggable in a hidden pane's rail during a session", () => {
      seedRailWithDivider();
      useLayoutEditorStore.getState().beginSession({
        entry: "pointer",
        source: "direct_ui",
        startedAt: 0,
        origin: { kind: "tab" },
      });

      renderRail(false);

      expect(
        screen
          .getByTestId("epic-sidebar-rail")
          .querySelectorAll("[data-layout-draggable]"),
      ).toHaveLength(0);
      // The divider is still drawn - just as the same resting spacer it is
      // outside a session, never omitted.
      for (const divider of screen.getAllByTestId("epic-rail-divider")) {
        expect(divider.hasAttribute("data-rail-divider-resting")).toBe(true);
      }
    });
  });

  describe("Pull Requests presence gate", () => {
    function renderRail() {
      return render(
        <EpicLeftPanelRail
          epicId={EPIC_ID}
          tabId={TAB_ID}
          orientation="vertical"
        />,
      );
    }

    it("keeps the rail icon while the epic has a PR", () => {
      renderRail();

      expect(screen.getByTestId("epic-rail-pull-requests")).not.toBeNull();
    });

    it("drops the rail icon for an epic with no PRs", () => {
      setPullRequestPresence(false);
      renderRail();

      expect(screen.queryByTestId("epic-rail-pull-requests")).toBeNull();
      // The gate must not disturb its neighbours in the rail.
      expect(screen.getByTestId("epic-rail-git-diff")).not.toBeNull();
      expect(screen.getByTestId("epic-rail-file-tree")).not.toBeNull();
    });

    it("keeps the rail icon for a PR-less epic the user checked on", () => {
      setPullRequestPresence(false);
      setRailVisibilityOverride("pull-requests", true);
      renderRail();

      expect(screen.getByTestId("epic-rail-pull-requests")).not.toBeNull();
    });

    it("drops the rail icon for a populated epic the user unchecked", () => {
      setRailVisibilityOverride("pull-requests", false);
      renderRail();

      expect(screen.queryByTestId("epic-rail-pull-requests")).toBeNull();
    });

    it("scopes pull request presence to the canvas host", () => {
      // A baseline recorded under a different host must not reveal the panel
      // here - PR discovery is per (hostId, epicId).
      usePrPresenceStore.setState({
        hasItemsByScopeKey: {
          [prPresenceScopeKey("some-other-host", EPIC_ID)]: true,
        },
      });
      renderRail();

      expect(screen.queryByTestId("epic-rail-pull-requests")).toBeNull();
    });
  });
  describe("presence still reveals a gated panel", () => {
    function renderRail() {
      return render(
        <EpicLeftPanelRail
          epicId={EPIC_ID}
          tabId={TAB_ID}
          orientation="vertical"
        />,
      );
    }

    it("adds the Pull Requests icon the moment a PR is discovered", () => {
      setPullRequestPresence(false);
      renderRail();
      expect(screen.queryByTestId("epic-rail-pull-requests")).toBeNull();

      act(() => {
        setPullRequestPresence(true);
      });

      expect(screen.getByTestId("epic-rail-pull-requests")).not.toBeNull();
    });

    it("adds the Comments icon the moment the panel is revealed", () => {
      testState.activeArtifactId = "artifact-1";
      testState.activeArtifact = { kind: "spec" };
      renderRail();
      expect(screen.queryByTestId("epic-rail-comments")).toBeNull();

      act(() => {
        useLeftPanelStore.getState().revealCommentsPanel(TAB_ID);
      });

      expect(screen.getByTestId("epic-rail-comments")).not.toBeNull();
    });

    it("keeps a panel the user switched off hidden when presence arrives", () => {
      // The whole point of the override: an explicit "off" outranks the
      // presence gate, in both directions and at any later moment.
      setPullRequestPresence(false);
      setRailVisibilityOverride("pull-requests", false);
      setRailVisibilityOverride("comments", false);
      testState.activeArtifactId = "artifact-1";
      testState.activeArtifact = { kind: "spec" };
      renderRail();

      act(() => {
        setPullRequestPresence(true);
        useLeftPanelStore.getState().revealCommentsPanel(TAB_ID);
      });

      expect(screen.queryByTestId("epic-rail-pull-requests")).toBeNull();
      expect(screen.queryByTestId("epic-rail-comments")).toBeNull();
    });

    it("resumes following presence once the override is cleared", () => {
      setPullRequestPresence(true);
      setRailVisibilityOverride("pull-requests", false);
      renderRail();
      expect(screen.queryByTestId("epic-rail-pull-requests")).toBeNull();

      act(() => {
        setRailVisibilityOverride("pull-requests", null);
      });

      expect(screen.getByTestId("epic-rail-pull-requests")).not.toBeNull();
    });
  });

  describe("live and loading panel availability", () => {
    function renderLiveHost(): void {
      render(
        <SnapshotLoadingProvider
          value={{ snapshotLoaded: true, snapshotFetchError: null }}
        >
          <SidebarProvider>
            <EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />
          </SidebarProvider>
        </SnapshotLoadingProvider>,
      );
    }

    function renderLoadingHost(): void {
      render(
        <SidebarProvider>
          <EpicLeftPanelLoadingHost epicId={EPIC_ID} tabId={TAB_ID} />
        </SidebarProvider>,
      );
    }

    function renderRail(): void {
      render(
        <EpicLeftPanelRail
          epicId={EPIC_ID}
          tabId={TAB_ID}
          orientation="vertical"
        />,
      );
    }

    it.each([
      { unserved: "no-access" as const, loading: false },
      { unserved: "not-found" as const, loading: false },
      { unserved: "looking" as const, loading: true },
    ])(
      "draws loading bars with no session for a $unserved task: $loading",
      ({ unserved, loading }) => {
        render(
          <EpicSessionPresentationContext.Provider
            value={{
              kind: "failed",
              targetHostId: null,
              originalHostId: null,
              unserved,
              retry: () => undefined,
              openOnOriginalHost: () => undefined,
            }}
          >
            <SidebarProvider>
              <EpicLeftPanelLoadingHost epicId={EPIC_ID} tabId={TAB_ID} />
            </SidebarProvider>
          </EpicSessionPresentationContext.Provider>,
        );

        expect(
          screen.getByTestId("epic-sidebar").querySelector("[aria-busy]") !==
            null,
        ).toBe(loading);
      },
    );

    it.each([
      ["live", renderLiveHost],
      ["loading", renderLoadingHost],
    ] as const)(
      "hides the empty %s assistant sidebar until a panel returns",
      (_state, renderHost) => {
        assistant.task = true;
        for (const id of [
          "artifacts",
          "terminals",
          "browsers",
          "comments",
        ] as const) {
          setRailVisibilityOverride(id, false);
        }
        renderHost();
        expect(screen.queryByTestId("epic-sidebar")).toBeNull();

        act(() => setRailVisibilityOverride("artifacts", true));
        expect(
          screen.getByTestId("epic-sidebar").getAttribute("data-left-panel-id"),
        ).toBe("artifacts");
      },
    );

    it("reads presence under the canvas host for live, loading and rail availability", () => {
      canvasHostState.id = OTHER_HOST_ID;
      setPullRequestPresenceForHost(OTHER_HOST_ID, true);
      useLeftPanelStore.getState().setActivePanelId(TAB_ID, "pull-requests");

      renderLiveHost();
      expect(
        screen.getByTestId("epic-sidebar").getAttribute("data-left-panel-id"),
      ).toBe("pull-requests");

      cleanup();
      renderLoadingHost();
      expect(
        screen.getByTestId("epic-sidebar").getAttribute("data-left-panel-id"),
      ).toBe("pull-requests");

      cleanup();
      renderRail();
      expect(screen.getByTestId("epic-rail-pull-requests")).not.toBeNull();
    });

    it("ignores presence recorded under a host other than the canvas host", () => {
      setPullRequestPresenceForHost(OTHER_HOST_ID, true);
      renderRail();
      expect(screen.queryByTestId("epic-rail-pull-requests")).toBeNull();

      act(() => {
        setPullRequestPresenceForHost(HOST_ID, true);
      });

      expect(screen.getByTestId("epic-rail-pull-requests")).not.toBeNull();
    });

    it("retains an active PR panel across a canvas-host switch until the new host is observed", () => {
      setPullRequestPresenceForHost(HOST_ID, true);
      useLeftPanelStore.getState().setActivePanelId(TAB_ID, "pull-requests");
      const rail = () => (
        <EpicLeftPanelRail
          epicId={EPIC_ID}
          tabId={TAB_ID}
          orientation="vertical"
        />
      );
      const rendered = render(rail());

      expect(screen.getByTestId("epic-rail-pull-requests")).not.toBeNull();

      canvasHostState.id = OTHER_HOST_ID;
      act(() => {
        usePrPresenceStore.setState({ hasItemsByScopeKey: {} });
      });
      rendered.rerender(rail());

      expect(screen.getByTestId("epic-rail-pull-requests")).not.toBeNull();

      act(() => {
        useLeftPanelStore.getState().setActivePanelId(TAB_ID, "bots");
      });
      expect(screen.queryByTestId("epic-rail-pull-requests")).toBeNull();

      act(() => {
        setPullRequestPresenceForHost(OTHER_HOST_ID, true);
      });
      expect(screen.getByTestId("epic-rail-pull-requests")).not.toBeNull();

      act(() => {
        setRailVisibilityOverride("pull-requests", false);
      });
      expect(screen.queryByTestId("epic-rail-pull-requests")).toBeNull();

      rendered.unmount();
    });
  });

  describe("rail context menu", () => {
    function renderRail() {
      return render(
        <EpicLeftPanelRail
          epicId={EPIC_ID}
          tabId={TAB_ID}
          orientation="vertical"
        />,
      );
    }

    function openRailMenu(): void {
      fireEvent.contextMenu(screen.getByTestId("epic-sidebar-rail"));
    }

    function menuPanelNames(): ReadonlyArray<string> {
      return screen
        .getAllByRole("menuitemcheckbox")
        .map((item) =>
          item.textContent.replace(
            /No PRs yet|Needs.*|Bots always stays shown\./,
            "",
          ),
        );
    }

    it("lists every panel with its current visibility", () => {
      testState.activeArtifactId = "artifact-1";
      testState.activeArtifact = { kind: "spec" };
      renderRail();
      openRailMenu();

      // Every panel is offered, not just the gated ones - the menu is the only
      // place a hidden panel can be found again - in the rail's own order.
      expect(menuPanelNames()).toEqual([
        "Bots",
        "Artifacts",
        "Terminals",
        "Browsers",
        "Mobile simulators",
        "Git Diff",
        "Pull Requests",
        "File Tree",
        "Sharing",
        "Comments",
      ]);
      // Checked state mirrors the rail: PRs are present, comments are not yet
      // revealed.
      expect(
        screen
          .getByTestId("epic-rail-toggle-pull-requests")
          .getAttribute("aria-checked"),
      ).toBe("true");
      expect(
        screen
          .getByTestId("epic-rail-toggle-comments")
          .getAttribute("aria-checked"),
      ).toBe("false");
    });

    it("lists no Bots, folder or sharing panel in the assistant task", () => {
      assistant.task = true;
      renderRail();
      openRailMenu();

      expect(menuPanelNames()).toEqual([
        "Artifacts",
        "Terminals",
        "Browsers",
        "Comments",
      ]);
    });

    it("shows Artifacts in the assistant task whose stored panel is Bots", () => {
      assistant.task = true;
      useLeftPanelStore.getState().setActivePanelIdAndExpand(TAB_ID, "bots");
      renderRail();

      expect(
        screen.getByTestId("epic-rail-artifacts").getAttribute("aria-current"),
      ).toBe("true");
      expect(screen.queryByTestId("epic-rail-bots")).toBeNull();
    });

    it("follows the rail when a panel is moved", () => {
      const { arrangement } = useLayoutStore.getState();
      useLayoutStore.getState().setArrangement({
        ...arrangement,
        rail: [
          ...arrangement.rail.filter((entry) => entry.id === "railTerminals"),
          ...arrangement.rail.filter((entry) => entry.id !== "railTerminals"),
        ],
      });
      renderRail();
      openRailMenu();

      expect(menuPanelNames().slice(0, 3)).toEqual([
        "Terminals",
        "Bots",
        "Artifacts",
      ]);
    });

    it("hides a panel when its item is unchecked", () => {
      renderRail();
      openRailMenu();

      fireEvent.click(screen.getByTestId("epic-rail-toggle-terminals"));

      expect(visibilityOverrides()).toEqual({
        terminals: false,
      });
      expect(screen.queryByTestId("epic-rail-terminals")).toBeNull();
    });

    it("reveals a presence-gated panel when its item is checked", () => {
      setPullRequestPresence(false);
      renderRail();
      expect(screen.queryByTestId("epic-rail-pull-requests")).toBeNull();

      openRailMenu();
      fireEvent.click(screen.getByTestId("epic-rail-toggle-pull-requests"));

      expect(screen.getByTestId("epic-rail-pull-requests")).not.toBeNull();
    });

    it("reveals a panel the layout ships hidden, and hides it again", () => {
      // As a new install has it: no choice stored, so File Tree is off.
      useLayoutStore.setState({ overrides: {} });
      renderRail();
      expect(screen.queryByTestId("epic-rail-file-tree")).toBeNull();

      openRailMenu();
      fireEvent.click(screen.getByTestId("epic-rail-toggle-file-tree"));

      expect(screen.getByTestId("epic-rail-file-tree")).not.toBeNull();

      // Back to what the layout says without a choice, so nothing is stored.
      openRailMenu();
      fireEvent.click(screen.getByTestId("epic-rail-toggle-file-tree"));

      expect(screen.queryByTestId("epic-rail-file-tree")).toBeNull();
      expect(useLayoutStore.getState().overrides).toEqual({});
    });

    it("stores nothing when the checked value already matches the panel's rule", () => {
      renderRail();
      openRailMenu();

      // Re-checking an already-visible panel must not freeze today's answer:
      // Pull Requests has to keep following PR discovery. Selecting closes the
      // menu, so the second toggle needs it reopened.
      fireEvent.click(screen.getByTestId("epic-rail-toggle-pull-requests"));
      openRailMenu();
      fireEvent.click(screen.getByTestId("epic-rail-toggle-pull-requests"));

      expect(visibilityOverrides()).toEqual({});
    });

    it("offers a direct hide for the icon that was right-clicked", () => {
      renderRail();

      fireEvent.contextMenu(screen.getByTestId("epic-rail-terminals"));
      fireEvent.click(screen.getByTestId("epic-rail-hide-pointed-panel"));

      expect(visibilityOverrides()).toEqual({
        terminals: false,
      });
    });

    it("omits the direct hide when the empty rail was right-clicked", () => {
      renderRail();
      openRailMenu();

      expect(screen.queryByTestId("epic-rail-hide-pointed-panel")).toBeNull();
    });

    it("targets the icon under the pointer, not the last one right-clicked", () => {
      renderRail();

      fireEvent.contextMenu(screen.getByTestId("epic-rail-terminals"));
      expect(
        screen.getByTestId("epic-rail-hide-pointed-panel").textContent,
      ).toBe("Hide 'Terminals'");

      // Rail background next: the capture-phase reset has to clear the panel
      // the previous right-click recorded.
      openRailMenu();
      expect(screen.queryByTestId("epic-rail-hide-pointed-panel")).toBeNull();
    });

    it("offers one Unstack per member for a stack's icon, dissolving one member on click (L-181)", () => {
      renderRail();

      fireEvent.contextMenu(screen.getByTestId("epic-rail-bots"));
      expect(screen.getByTestId("epic-rail-unstack-bots").textContent).toBe(
        "Unstack 'Bots'",
      );
      expect(
        screen.getByTestId("epic-rail-unstack-artifacts").textContent,
      ).toBe("Unstack 'Artifacts'");

      fireEvent.click(screen.getByTestId("epic-rail-unstack-artifacts"));

      expect(screen.queryByTestId("epic-rail-stack")).toBeNull();
      expect(screen.getByTestId("epic-rail-bots")).not.toBeNull();
      expect(screen.getByTestId("epic-rail-artifacts")).not.toBeNull();
    });

    it("offers Unstack for every member of a 3-stack, right-clicked from its one icon", () => {
      const withoutBrowsersStack = unstackRail(
        currentLayoutArrangement(),
        BROWSERS_SIMULATORS_STACK_ID,
      );
      const withTerminals = stackRailPanels(
        withoutBrowsersStack,
        "browsers",
        "terminals",
        "stack",
      );
      const withSimulators = stackRailPanels(
        withTerminals,
        "simulators",
        "terminals",
        "stack",
      );
      useLayoutStore.getState().setArrangement(withSimulators);
      useLayoutStore.getState().setRegionValues("railSimulators", {
        shown: "shown",
      });
      renderRail();

      fireEvent.contextMenu(screen.getByTestId("epic-rail-terminals"));

      expect(
        screen.getByTestId("epic-rail-unstack-terminals").textContent,
      ).toBe("Unstack 'Terminals'");
      expect(screen.getByTestId("epic-rail-unstack-browsers").textContent).toBe(
        "Unstack 'Browsers'",
      );
      expect(
        screen.getByTestId("epic-rail-unstack-simulators").textContent,
      ).toBe("Unstack 'Mobile simulators'");
    });

    it("omits Unstack for a rail icon that is not in a stack", () => {
      renderRail();

      fireEvent.contextMenu(screen.getByTestId("epic-rail-sharing"));

      expect(screen.queryByTestId("epic-rail-unstack-sharing")).toBeNull();
    });

    it("refuses to hide Bots, and says why, even when a stored layout hides every other panel and Bots too", () => {
      for (const panelId of [
        "bots",
        "terminals",
        "browsers",
        "artifacts",
        "git-diff",
        "pull-requests",
        "file-tree",
        "sharing",
      ] as const) {
        setRailVisibilityOverride(panelId, false);
      }
      renderRail();
      openRailMenu();

      // Bots is always shown, whatever a stored layout says of it, so a rail
      // can never be left empty; the menu reads it as checked and locked.
      const lastItem = screen.getByTestId("epic-rail-toggle-bots");
      expect(lastItem.getAttribute("aria-checked")).toBe("true");
      // Off but still in keyboard focus, so its reason can be reached.
      expect(lastItem.getAttribute("aria-disabled")).toBe("true");
      expect(lastItem.getAttribute("data-disabled")).toBeNull();
      expect(lastItem.textContent).toContain("Bots always stays shown.");
      expect(screen.queryByTestId("epic-rail-hide-pointed-panel")).toBeNull();

      fireEvent.click(lastItem);
      expect(visibilityOverrides().bots).toBeUndefined();
    });

    it("offers no direct hide for the Bots icon, and says why on its menu item", () => {
      renderRail();

      fireEvent.contextMenu(screen.getByTestId("epic-rail-bots"));

      expect(screen.queryByTestId("epic-rail-hide-pointed-panel")).toBeNull();
      expect(screen.getByTestId("epic-rail-toggle-bots").textContent).toContain(
        "Bots always stays shown.",
      );
      expect(
        screen.getByTestId("epic-rail-toggle-terminals").textContent,
      ).not.toContain("always stays shown");
    });

    it("still locks Bots when Pull requests is auto and drawn in this task: only saved Shown counts", () => {
      for (const panelId of [
        "bots",
        "terminals",
        "browsers",
        "artifacts",
        "git-diff",
        "file-tree",
        "sharing",
        "comments",
      ] as const) {
        setRailVisibilityOverride(panelId, false);
      }
      // Pull requests keeps its default `auto` and this epic has one, so the
      // rail DRAWS it. The saved layout must still hold in a task with none.
      setPullRequestPresence(true);
      renderRail();
      expect(screen.getByTestId("epic-rail-pull-requests")).not.toBeNull();
      openRailMenu();

      const lastItem = screen.getByTestId("epic-rail-toggle-bots");
      // Off but still in keyboard focus, so its reason can be reached.
      expect(lastItem.getAttribute("aria-disabled")).toBe("true");
      expect(lastItem.getAttribute("data-disabled")).toBeNull();
      expect(lastItem.textContent).toContain("Bots always stays shown.");
      expect(screen.queryByTestId("epic-rail-hide-pointed-panel")).toBeNull();
    });

    it("highlights the fallback icon when the active panel is hidden", () => {
      useLeftPanelStore.getState().setActivePanelId(TAB_ID, "sharing");
      setRailVisibilityOverride("sharing", false);
      renderRail();

      // The body falls back to Bots, so the rail must mark Bots - not sit
      // with no icon current at all.
      expect(
        screen.getByTestId("epic-rail-bots").getAttribute("aria-current"),
      ).toBe("true");
    });
  });
});

describe("a lone panel other than Bots folds and keeps its fold", () => {
  beforeEach(() => {
    resetLeftPanelStore();
    resetDndStore();
    resetTestState();
    setPullRequestPresence(false);
  });

  afterEach(() => {
    cleanup();
    resetLeftPanelStore();
    resetDndStore();
    resetTestState();
  });

  function renderHost(): void {
    render(
      <QueryClientProvider client={testQueryClient}>
        <SidebarProvider>
          <EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />
        </SidebarProvider>
      </QueryClientProvider>,
    );
  }

  it("honours a persisted fold on a lone Git Diff panel and opens it from its header", async () => {
    window.localStorage.setItem(
      persistKey(STORE_KEYS.leftPanel),
      JSON.stringify({
        state: {
          activePanelIdByTabId: { [TAB_ID]: "git-diff" },
          panelSectionCollapsedByPanelId: { "git-diff": true },
        },
        version: 3,
      }),
    );
    await useLeftPanelStore.persist.rehydrate();
    renderHost();

    expect(screen.queryByTestId("epic-test-git-diff-body")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Expand Git Diff" }),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Expand Git Diff" }));
    expect(screen.getByTestId("epic-test-git-diff-body")).toBeTruthy();
  });

  it("persists folding the lone panel across store reset and rehydration", async () => {
    useLeftPanelStore.getState().setActivePanelId(TAB_ID, "git-diff");
    renderHost();
    fireEvent.click(screen.getByRole("button", { name: "Collapse Git Diff" }));
    expect(screen.queryByTestId("epic-test-git-diff-body")).toBeNull();

    const key = persistKey(STORE_KEYS.leftPanel);
    const savedRecord = window.localStorage.getItem(key);
    if (savedRecord === null) throw new Error("left panel state was not saved");
    cleanup();
    resetLeftPanelStore();
    window.localStorage.setItem(key, savedRecord);
    await useLeftPanelStore.persist.rehydrate();
    renderHost();

    expect(screen.queryByTestId("epic-test-git-diff-body")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Expand Git Diff" }),
    ).not.toBeNull();
  });
});

/**
 * A stacked pair shares the body as two sections with a resize handle
 * between them; a lone panel is one section without a split handle. Every
 * section keeps its fold control in either shape.
 *
 * Terminals with Browsers rather than the shipped Bots-with-Artifacts pair,
 * because those two panels' bodies render without an epic session - the same
 * reason every other host case in this file activates Terminals. The join is
 * made the way the inspector's row action makes it, with the panel BELOW as
 * the source, so Terminals stays above Browsers and nothing is reordered
 * (L-170).
 */
describe("a stacked pair vs a lone panel in the body", () => {
  beforeEach(() => {
    resetLeftPanelStore();
    resetDndStore();
    resetTestState();
    setPullRequestPresence(false);
    // The cases below stack Browsers with Terminals, so they start from a rail
    // where Browsers stands alone.
    act(() => {
      applyRail(
        DEFAULT_RAIL.filter(
          (entry) => entry.id !== BROWSERS_SIMULATORS_STACK_ID,
        ),
      );
    });
  });

  afterEach(() => {
    cleanup();
    resetLeftPanelStore();
    resetDndStore();
    resetTestState();
  });

  function renderHost(): void {
    render(
      <QueryClientProvider client={testQueryClient}>
        <SidebarProvider>
          <EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />
        </SidebarProvider>
      </QueryClientProvider>,
    );
  }

  function sectionIds(): ReadonlyArray<string | null> {
    return Array.from(
      screen
        .getByTestId("epic-sidebar")
        .querySelectorAll("[data-left-panel-section-id]"),
    ).map((section) => section.getAttribute("data-left-panel-section-id"));
  }

  it("draws fold controls for two stacked sections and for a lone section", () => {
    useLeftPanelStore.getState().setActivePanelId(TAB_ID, "terminals");
    act(() => {
      applyRail(
        stackRailPanels(
          currentLayoutArrangement(),
          "browsers",
          "terminals",
          "stack",
        ).rail,
      );
    });
    renderHost();

    expect(sectionIds()).toEqual(["terminals", "browsers"]);
    expect(screen.getByTestId("split-resize-handle")).not.toBeNull();
    // Each section keeps its own fold control.
    expect(
      screen.getByRole("button", { name: "Collapse Terminals" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Collapse Browsers" }),
    ).not.toBeNull();

    cleanup();
    // With the stack removed, the section still has its own fold control.
    act(() => {
      applyRail(
        unstackRail(
          currentLayoutArrangement(),
          "stack:railTerminals+railBrowsers",
        ).rail,
      );
    });
    renderHost();

    expect(sectionIds()).toEqual(["terminals"]);
    expect(screen.queryByTestId("split-resize-handle")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Collapse Terminals" }),
    ).not.toBeNull();
  });

  it("folds the last expanded member of a pair and can open either section again", () => {
    useLeftPanelStore.getState().setActivePanelId(TAB_ID, "terminals");
    act(() => {
      applyRail(
        stackRailPanels(
          currentLayoutArrangement(),
          "browsers",
          "terminals",
          "stack",
        ).rail,
      );
    });
    renderHost();

    expect(screen.getByTestId("epic-browsers-panel-list")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Collapse Browsers" }));

    fireEvent.click(screen.getByRole("button", { name: "Collapse Terminals" }));
    expect(screen.queryByTestId("split-resize-handle")).toBeNull();
    expect(screen.queryByTestId("epic-test-terminals-body")).toBeNull();
    expect(screen.queryByTestId("epic-browsers-panel-list")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Expand Terminals" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Expand Browsers" }),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Expand Terminals" }));
    expect(screen.getByTestId("epic-test-terminals-body")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Expand Browsers" }));
    expect(screen.getByTestId("epic-browsers-panel-list")).not.toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Collapse Browsers" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("hands a collapsed section's space to its partner", () => {
    useLeftPanelStore.getState().setActivePanelId(TAB_ID, "terminals");
    act(() => {
      applyRail(
        stackRailPanels(
          currentLayoutArrangement(),
          "browsers",
          "terminals",
          "stack",
        ).rail,
      );
    });
    renderHost();

    fireEvent.click(screen.getByRole("button", { name: "Collapse Browsers" }));

    // Both sections remain; the folded one draws only its header.
    expect(sectionIds()).toEqual(["terminals", "browsers"]);
    expect(
      screen.getByTestId("epic-left-panel-section-browsers").className,
    ).toContain("flex-none");
    expect(
      screen.getByTestId("epic-left-panel-section-terminals").className,
    ).toContain("flex-1");
    // No handle: there is nothing left to split.
    expect(screen.queryByTestId("split-resize-handle")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Expand Browsers" }),
    ).not.toBeNull();
  });

  describe("a stack of three", () => {
    // Terminals, Browsers and Git diff rather than the shipped pair's
    // members: like the pair above, their bodies render without an epic
    // session.
    function stackThree(): void {
      useLeftPanelStore.getState().setActivePanelId(TAB_ID, "terminals");
      act(() => {
        applyRail(
          stackRailPanels(
            currentLayoutArrangement(),
            "browsers",
            "terminals",
            "stack",
          ).rail,
        );
      });
      act(() => {
        applyRail(
          stackRailPanels(
            currentLayoutArrangement(),
            "git-diff",
            "terminals",
            "stack",
          ).rail,
        );
      });
    }

    function collapse(...panelIds: ReadonlyArray<string>): void {
      useLeftPanelStore.setState({
        panelSectionCollapsedByPanelId: Object.fromEntries(
          panelIds.map((panelId) => [panelId, true]),
        ),
      });
    }

    function flexGrowOf(panelId: string): number {
      const child = screen
        .getByTestId(`epic-left-panel-section-${panelId}`)
        .closest<HTMLElement>("[data-split-child]");
      if (child === null) throw new Error(`no split child for ${panelId}`);
      return Number(child.style.flexGrow);
    }

    it("keeps the handle and the stored split between the open members when one collapses", () => {
      stackThree();
      useLeftPanelStore.setState({
        panelSectionWeightsByPanelId: {
          terminals: 30,
          browsers: 70,
          "git-diff": 50,
        },
      });
      collapse("git-diff");
      renderHost();

      expect(sectionIds()).toEqual(["terminals", "browsers", "git-diff"]);
      expect(screen.getAllByTestId("split-resize-handle")).toHaveLength(1);
      expect(flexGrowOf("terminals")).toBeCloseTo(0.3);
      expect(flexGrowOf("browsers")).toBeCloseTo(0.7);
      expect(
        screen.getByRole("button", { name: "Expand Git Diff" }),
      ).not.toBeNull();
    });

    it("keeps a collapsed member's header actions reachable while its body is hidden", () => {
      stackThree();
      collapse("git-diff");
      renderHost();

      expect(screen.queryByTestId("epic-test-git-diff-body")).toBeNull();
      // The header is all a collapsed member draws, so it is the only way to
      // the panel's own actions until the user expands it again.
      expect(
        screen.getByRole("button", { name: "More Git Diff actions" }),
      ).not.toBeNull();
    });

    it("splits the open members around a collapsed one in the middle, which keeps its header", () => {
      stackThree();
      renderHost();

      expect(sectionIds()).toEqual(["terminals", "browsers", "git-diff"]);
      expect(screen.getByTestId("epic-browsers-panel-list")).not.toBeNull();
      fireEvent.click(
        screen.getByRole("button", { name: "Collapse Browsers" }),
      );
      expect(screen.getAllByTestId("split-resize-handle")).toHaveLength(1);
      expect(
        screen.getByRole("button", { name: "Expand Browsers" }),
      ).not.toBeNull();
      expect(screen.getByTestId("epic-test-terminals-body")).not.toBeNull();
      expect(screen.getByTestId("epic-test-git-diff-body")).not.toBeNull();
      expect(screen.queryByTestId("epic-browsers-panel-list")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Expand Browsers" }));
      expect(screen.getByTestId("epic-browsers-panel-list")).not.toBeNull();
    });

    it("keeps the third panel foldable after two folds and opens it again", () => {
      stackThree();
      renderHost();

      expect(screen.getByTestId("epic-browsers-panel-list")).not.toBeNull();
      fireEvent.click(
        screen.getByRole("button", { name: "Collapse Browsers" }),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Collapse Terminals" }),
      );
      expect(screen.queryByTestId("split-resize-handle")).toBeNull();
      expect(screen.queryByTestId("epic-test-terminals-body")).toBeNull();
      expect(screen.queryByTestId("epic-browsers-panel-list")).toBeNull();
      expect(
        screen.getByRole("button", { name: "Collapse Git Diff" }),
      ).not.toBeNull();

      fireEvent.click(
        screen.getByRole("button", { name: "Collapse Git Diff" }),
      );
      expect(screen.queryByTestId("epic-test-git-diff-body")).toBeNull();
      expect(screen.queryByTestId("split-resize-handle")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Expand Git Diff" }));
      expect(screen.getByTestId("epic-test-git-diff-body")).toBeTruthy();
    });

    it("keeps the saved folds when a panel leaves the stack", () => {
      stackThree();
      collapse("terminals", "browsers");
      act(() => {
        setRailVisibilityOverride("git-diff", false);
      });
      renderHost();

      expect(sectionIds()).toEqual(["terminals", "browsers"]);
      // Both saved folds remain effective after the open member leaves.
      const flexNone = ["terminals", "browsers"].filter((panelId) =>
        screen
          .getByTestId(`epic-left-panel-section-${panelId}`)
          .className.includes("flex-none"),
      );
      expect(flexNone).toHaveLength(2);
      expect(screen.queryByTestId("split-resize-handle")).toBeNull();
      expect(
        screen.getByRole("button", { name: "Expand Terminals" }),
      ).not.toBeNull();
      expect(
        screen.getByRole("button", { name: "Expand Browsers" }),
      ).not.toBeNull();
    });
  });

  it("registers the body droppable at the stack's TOP panel, not the active member, and draws the join/same drop cue (L-181, L-182)", () => {
    // Browsers is active, but Terminals is the top of the stack (L-181): the
    // body is one drop target for the whole stack, so it is Terminals the
    // droppable names, whichever member the user is looking at.
    useLeftPanelStore.getState().setActivePanelId(TAB_ID, "browsers");
    act(() => {
      applyRail(
        stackRailPanels(
          currentLayoutArrangement(),
          "browsers",
          "terminals",
          "stack",
        ).rail,
      );
    });
    renderHost();

    expect(
      testState.droppableInputs.find(
        (input) =>
          typeof input.data === "object" &&
          input.data !== null &&
          "kind" in input.data &&
          input.data.kind === "left-panel-body",
      )?.data,
    ).toEqual({
      kind: "left-panel-body",
      viewTabId: TAB_ID,
      panelId: "terminals",
    });

    const dragSource: EpicCanvasLeftPanelRailDragData = {
      kind: "left-panel-rail-item",
      viewTabId: TAB_ID,
      panelId: "git-diff",
      origin: "rail",
    };
    const combineOnTop: EpicCanvasDropPreview = {
      kind: "left-panel-rail",
      viewTabId: TAB_ID,
      panelId: "terminals",
      position: "combine",
    };

    // A join joining the stack draws "join".
    act(() => {
      setRailDragState(dragSource, combineOnTop);
    });
    expect(
      screen
        .getByTestId("epic-sidebar")
        .querySelector("[data-body-drop-cue]")
        ?.getAttribute("data-body-drop-cue"),
    ).toBe("join");

    // A preview aimed at some other panel draws nothing.
    act(() => {
      setRailDragState(dragSource, {
        kind: "left-panel-rail",
        viewTabId: TAB_ID,
        panelId: "git-diff",
        position: "before",
      });
    });
    expect(
      screen.getByTestId("epic-sidebar").querySelector("[data-body-drop-cue]"),
    ).toBeNull();

    // A member of the stack itself is already there: "same" draws nothing.
    act(() => {
      setRailDragState(
        {
          kind: "left-panel-rail-item",
          viewTabId: TAB_ID,
          panelId: "browsers",
          origin: "panel-section",
        },
        combineOnTop,
      );
    });
    expect(
      screen.getByTestId("epic-sidebar").querySelector("[data-body-drop-cue]"),
    ).toBeNull();

    // Grown to four (terminals+browsers+git-diff+pull-requests): a FIFTH
    // panel still joins, since a stack has no cap.
    act(() => {
      applyRail(
        stackRailPanels(
          currentLayoutArrangement(),
          "git-diff",
          "terminals",
          "stack",
        ).rail,
      );
      applyRail(
        stackRailPanels(
          currentLayoutArrangement(),
          "pull-requests",
          "terminals",
          "stack",
        ).rail,
      );
    });
    act(() => {
      setRailDragState(
        {
          kind: "left-panel-rail-item",
          viewTabId: TAB_ID,
          panelId: "file-tree",
          origin: "rail",
        },
        combineOnTop,
      );
    });
    expect(
      screen
        .getByTestId("epic-sidebar")
        .querySelector("[data-body-drop-cue]")
        ?.getAttribute("data-body-drop-cue"),
    ).toBe("join");
  });
});

describe("Browsers panel registration", () => {
  beforeEach(() => {
    resetLeftPanelStore();
    resetDndStore();
    resetTestState();
    setPullRequestPresence(false);
    browserPanelState.value = {
      lifecycle: "live",
      items: [],
      errorMessage: null,
      retry: vi.fn(),
      closeTab: vi.fn(() => Promise.resolve()),
    };
    browserCanvasState.prepareOpenTileInTabFocusTarget.mockReset();
    browserCanvasState.prepareSetActiveTileTabFocusTarget.mockReset();
  });

  afterEach(() => {
    cleanup();
    resetLeftPanelStore();
    resetDndStore();
    resetTestState();
    setPullRequestPresence(false);
  });

  it("activates the registered browser body and keeps sibling panel mechanics", () => {
    useLeftPanelStore.getState().setActivePanelId(TAB_ID, "terminals");
    act(() => {
      applyRail(
        unstackRail(
          currentLayoutArrangement(),
          "stack:railBrowsers+railSimulators",
        ).rail,
      );
    });

    // The browsers body reaches Query through its add action, so this panel
    // cannot mount without a client - unlike the siblings it is compared to.
    render(
      <QueryClientProvider client={testQueryClient}>
        <BrowserCatalogContext.Provider
          value={{
            status: "ready",
            scope: "cloud",
            records: [],
            refetch: vi.fn(),
          }}
        >
          <EpicLeftPanelRail
            epicId={EPIC_ID}
            tabId={TAB_ID}
            orientation="vertical"
          />
          <SidebarProvider>
            <EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />
          </SidebarProvider>
        </BrowserCatalogContext.Provider>
      </QueryClientProvider>,
    );

    const rail = screen.getByTestId("epic-sidebar-rail");
    const railIds = Array.from(rail.children).map((child) =>
      child.getAttribute("data-testid"),
    );
    expect(railIds.indexOf("epic-rail-stack")).toBe(0);
    expect(railIds.indexOf("epic-rail-stack")).toBeLessThan(
      railIds.indexOf("epic-rail-terminals"),
    );
    expect(railIds.indexOf("epic-rail-terminals")).toBeLessThan(
      railIds.indexOf("epic-rail-browsers"),
    );
    expect(
      screen.getByTestId("epic-sidebar").getAttribute("data-left-panel-id"),
    ).toBe("terminals");
    expect(screen.getByTestId("epic-test-terminals-body")).toBeTruthy();

    fireEvent.click(screen.getByTestId("epic-rail-browsers"));

    expect(useLeftPanelStore.getState().getActivePanelId(TAB_ID)).toBe(
      "browsers",
    );
    expect(
      screen.getByTestId("epic-sidebar").getAttribute("data-left-panel-id"),
    ).toBe("browsers");
    expect(screen.getByTestId("browser-list-empty-state")).toBeTruthy();

    // Dragging Browsers before Terminals reorders the flat rail directly -
    // both are lone panels, so there is no group for either to leave or join.
    act(() => {
      applyRail(
        moveRailPanelBeside(currentLayoutArrangement(), {
          sourcePanelId: "browsers",
          targetPanelId: "terminals",
          placeAfter: false,
          carry: "panel",
        }).rail,
      );
    });
    const reorderedRailIds = Array.from(
      screen.getByTestId("epic-sidebar-rail").children,
    ).map((child) => child.getAttribute("data-testid"));
    expect(reorderedRailIds.indexOf("epic-rail-browsers")).toBeLessThan(
      reorderedRailIds.indexOf("epic-rail-terminals"),
    );
  });

  it("opens search from the header of a lone folded Browsers panel", () => {
    useLeftPanelStore.getState().setActivePanelId(TAB_ID, "browsers");
    useLeftPanelStore.setState({
      panelSectionCollapsedByPanelId: { browsers: true },
    });
    act(() => {
      applyRail(
        unstackRail(
          currentLayoutArrangement(),
          "stack:railBrowsers+railSimulators",
        ).rail,
      );
    });
    render(
      <QueryClientProvider client={testQueryClient}>
        <BrowserCatalogContext.Provider
          value={{
            status: "ready",
            scope: "cloud",
            records: [
              {
                epicId: EPIC_ID,
                hostId: "host-1",
                sessionId: "session-1",
                inventoryRevision: 1,
                lastActivityAt: 1,
                tabs: [
                  {
                    tabId: "tab-1",
                    title: "Docs",
                    url: "https://docs.example",
                  },
                ],
              },
            ],
            refetch: vi.fn(),
          }}
        >
          <SidebarProvider>
            <EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />
          </SidebarProvider>
        </BrowserCatalogContext.Provider>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Search browsers" }));

    const input = screen.getByLabelText("Search browsers");
    expect(input).toBe(document.activeElement);
    expect(
      useLeftPanelStore.getState().panelSectionCollapsedByPanelId.browsers,
    ).not.toBe(true);
  });
});

describe("the horizontal rail's reported natural width (bug #1)", () => {
  const RAIL_PADDING_PX = 16;

  /**
   * The rail measures the span of its laid-out children plus its own padding.
   * jsdom does no layout, so both are stubbed: every child of the rail lays
   * out over `spanPx`, and the rail is padded 8px a side.
   */
  function stubRailLayout(spanPx: number): () => void {
    const rects = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function stubbedRect(this: Element) {
        return this.parentElement?.getAttribute("data-testid") ===
          "epic-sidebar-rail"
          ? new DOMRect(10, 0, spanPx, 40)
          : new DOMRect(0, 0, 0, 0);
      });
    // Tailwind's `px-2` is not in jsdom's stylesheet, so the same padding is
    // written as a rule `getComputedStyle` does read.
    const padding = document.createElement("style");
    padding.textContent =
      '[data-testid="epic-sidebar-rail"] { padding-left: 8px; padding-right: 8px; }';
    document.head.append(padding);
    return () => {
      rects.mockRestore();
      padding.remove();
    };
  }

  function reportedWidth(): number | undefined {
    return useSidebarRailWidthStore.getState().naturalWidthPxByTabId[TAB_ID];
  }

  function renderHorizontalRail(): RenderResult {
    return render(
      <EpicLeftPanelRail
        epicId={EPIC_ID}
        tabId={TAB_ID}
        orientation="horizontal"
      />,
    );
  }

  let restoreLayout: (() => void) | null = null;

  beforeEach(() => {
    resetLeftPanelStore();
    resetDndStore();
    resetTestState();
    setPullRequestPresence(true);
    useSidebarRailWidthStore.setState({ naturalWidthPxByTabId: {} });
  });

  afterEach(() => {
    cleanup();
    resetLeftPanelStore();
    resetDndStore();
    resetTestState();
    setPullRequestPresence(false);
    useSidebarRailWidthStore.setState({ naturalWidthPxByTabId: {} });
    restoreLayout?.();
    restoreLayout = null;
  });

  it("reports the children's span, not the width the rail was stretched to", () => {
    restoreLayout = stubRailLayout(250);
    // A `w-full` scroller's scrollWidth and clientWidth never drop below its
    // own width, so a 500px sidebar used to lock a 500px minimum.
    for (const property of ["scrollWidth", "clientWidth"]) {
      Object.defineProperty(HTMLElement.prototype, property, {
        configurable: true,
        get(this: HTMLElement) {
          return this.getAttribute("data-testid") === "epic-sidebar-rail"
            ? 500
            : 0;
        },
      });
    }
    try {
      renderHorizontalRail();

      expect(reportedWidth()).toBe(250 + RAIL_PADDING_PX);
    } finally {
      for (const property of ["scrollWidth", "clientWidth"]) {
        Object.defineProperty(HTMLElement.prototype, property, {
          configurable: true,
          get: () => 0,
        });
      }
    }
  });

  it("reports nothing for the collapsed vertical rail", () => {
    restoreLayout = stubRailLayout(344);

    render(
      <EpicLeftPanelRail
        epicId={EPIC_ID}
        tabId={TAB_ID}
        orientation="vertical"
      />,
    );

    expect(reportedWidth()).toBeUndefined();
  });

  it("publishes the span of its children plus its padding under the tab id once mounted horizontally, and clears it on unmount", () => {
    restoreLayout = stubRailLayout(344);

    const view = renderHorizontalRail();
    expect(reportedWidth()).toBe(344 + RAIL_PADDING_PX);

    view.unmount();

    expect(reportedWidth()).toBeUndefined();
  });

  it("re-measures once the rail's own item list changes", () => {
    restoreLayout = stubRailLayout(344);
    renderHorizontalRail();
    expect(reportedWidth()).toBe(344 + RAIL_PADDING_PX);

    // A narrower rail (one fewer icon) laying out over a SMALLER span: the
    // effect has to re-measure rather than keep the value from first mount.
    restoreLayout();
    restoreLayout = stubRailLayout(300);
    act(() => {
      setRailVisibilityOverride("sharing", false);
    });

    expect(reportedWidth()).toBe(300 + RAIL_PADDING_PX);
  });
});

function commentThread(
  resolved: boolean,
  revision: number,
): EpicCommentThreadRecord {
  return epicCommentThreadRecordSchema.parse({
    threadId: "thread-1",
    artifactId: "artifact-1",
    resolved,
    createdAt: 1,
    comments: [],
    data: { createdByUserId: "user-1", quotedText: "quoted" },
    revision,
  });
}

describe("Comments for an artifact with an open thread, never opened here", () => {
  let handle: OpenedStoreForTest | null = null;

  beforeEach(() => {
    useLayoutEditorStore.getState().endSession();
    resetLeftPanelStore();
    resetTestState();
  });

  afterEach(() => {
    cleanup();
    handle?.store.getState().dispose();
    handle = null;
    resetLeftPanelStore();
    resetTestState();
  });

  /** A task read over the lanes, holding `threads` on the active artifact. */
  function openTask(
    artifact: NonNullable<TestState["activeArtifact"]>,
    threads: readonly EpicCommentThreadRecord[],
  ): LaneSessionDriver {
    testState.activeArtifactId = "artifact-1";
    testState.activeArtifact = artifact;
    const lanes = createLaneSessionDriver({
      unaries: absentLaneUnaries(),
      onLanesOpened: null,
    });
    handle = openStoreForTest({
      epicId: EPIC_ID,
      userId: null,
      factories: lanes.factories,
      writeCommand: null,
    });
    lanes.serve(laneTask({ commentThreads: threads }));
    return lanes;
  }

  function renderRailAndPanel(): void {
    render(
      <QueryClientProvider client={testQueryClient}>
        <EpicSessionContext.Provider value={handle}>
          <SnapshotLoadingProvider
            value={{ snapshotLoaded: true, snapshotFetchError: null }}
          >
            <SidebarProvider>
              <EpicLeftPanelRail
                epicId={EPIC_ID}
                tabId={TAB_ID}
                orientation="vertical"
              />
              <EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />
            </SidebarProvider>
          </SnapshotLoadingProvider>
        </EpicSessionContext.Provider>
      </QueryClientProvider>,
    );
  }

  /** Artifacts on top of the stack, which is what its one icon opens. */
  function stackCommentsUnderArtifacts(): void {
    act(() => {
      applyRail(
        stackRailPanels(
          unstackRail(
            currentLayoutArrangement(),
            railStackId(["railBots", "railArtifacts"]),
          ),
          "comments",
          "artifacts",
          "panel",
        ).rail,
      );
    });
  }

  function resolveLastThread(lanes: LaneSessionDriver): void {
    act(() => {
      lanes.deliverStateDelta({
        ...NO_LANE_STATE_CHANGES,
        commentThreadUpserts: [commentThread(true, 2)],
      });
    });
  }

  const commentsBody = (): HTMLElement | null =>
    screen.queryByTestId("epic-test-comments-body");

  const spec = { kind: "spec", title: "Design doc" } as const;
  const pdf = {
    kind: "file",
    title: "report.pdf",
    relativePath: "report.pdf",
    object: { mediaType: "application/pdf" },
  } as const;

  it.each(
    [
      { what: "a Markdown artifact", artifact: spec },
      { what: "a PDF", artifact: pdf },
    ].flatMap((subject) => [
      { ...subject, threads: [], state: "no thread", shown: false },
      {
        ...subject,
        threads: [commentThread(true, 1)],
        state: "only a resolved thread",
        shown: false,
      },
      {
        ...subject,
        threads: [commentThread(false, 1)],
        state: "an open thread",
        shown: true,
      },
    ]),
  )(
    "puts its icon on the rail of $what with $state: $shown",
    ({ artifact, threads, shown }) => {
      openTask(artifact, threads);

      render(
        <EpicSessionContext.Provider value={handle}>
          <EpicLeftPanelRail
            epicId={EPIC_ID}
            tabId={TAB_ID}
            orientation="vertical"
          />
        </EpicSessionContext.Provider>,
      );

      expect(screen.queryByTestId("epic-rail-comments") !== null).toBe(shown);
    },
  );

  it.each([
    { what: "a Markdown artifact", artifact: spec },
    { what: "a PDF", artifact: pdf },
  ])(
    "keeps the panel opened from that icon, and the icon, after the last thread of $what is resolved",
    ({ artifact }) => {
      const lanes = openTask(artifact, [commentThread(false, 1)]);
      // The default panel, Bots, draws only inside a task's whole column.
      useLeftPanelStore.getState().setActivePanelId(TAB_ID, "git-diff");
      renderRailAndPanel();
      fireEvent.click(screen.getByTestId("epic-rail-comments"));

      resolveLastThread(lanes);

      expect(
        screen.getByTestId("epic-sidebar").getAttribute("data-left-panel-id"),
      ).toBe("comments");
      expect(screen.getByTestId("epic-rail-comments")).not.toBeNull();
    },
  );

  it("keeps the stacked Comments section its stack's icon opened after the last thread is resolved", () => {
    const lanes = openTask(spec, [commentThread(false, 1)]);
    stackCommentsUnderArtifacts();
    useLeftPanelStore.getState().setActivePanelId(TAB_ID, "git-diff");
    renderRailAndPanel();
    fireEvent.click(screen.getByTestId("epic-rail-artifacts"));
    expect(commentsBody()).not.toBeNull();

    resolveLastThread(lanes);

    expect(commentsBody()).not.toBeNull();
  });

  it("keeps the stacked Comments section a thread arriving drew after that thread is resolved", () => {
    const lanes = openTask(spec, []);
    stackCommentsUnderArtifacts();
    useLeftPanelStore.getState().setActivePanelId(TAB_ID, "artifacts");
    renderRailAndPanel();
    expect(commentsBody()).toBeNull();
    act(() => {
      lanes.deliverStateDelta({
        ...NO_LANE_STATE_CHANGES,
        commentThreadUpserts: [commentThread(false, 1)],
      });
    });
    expect(commentsBody()).not.toBeNull();

    resolveLastThread(lanes);

    expect(commentsBody()).not.toBeNull();
  });
});

describe("Comments icon where the task's computer only answers reads", () => {
  let handle: OpenedStoreForTest | null = null;
  /** What `epic.listCommentThreads` answers, and how often it was asked. */
  const reads = { resolved: false, count: 0 };

  beforeEach(() => {
    vi.useFakeTimers();
    useLayoutEditorStore.getState().endSession();
    resetLeftPanelStore();
    resetTestState();
    reads.resolved = false;
    reads.count = 0;
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "U", email: "u@example.com" },
        { userId: "user-1", username: "U" },
        [],
      );
  });

  afterEach(() => {
    cleanup();
    handle?.store.getState().dispose();
    handle = null;
    testQueryClient.clear();
    useAuthStore.getState().setSignedOut();
    resetLeftPanelStore();
    resetTestState();
    vi.useRealTimers();
  });

  async function advance(ms: number): Promise<void> {
    await act(() => vi.advanceTimersByTimeAsync(ms));
  }

  /** Past the next read, and the zero-delay timer that tells its observers. */
  async function nextPoll(): Promise<void> {
    await advance(15_000);
    await advance(1);
  }

  function commentsClient() {
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(testQueryClient),
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "req-comment-threads",
        handlers: {
          "epic.listCommentThreads": () => {
            reads.count += 1;
            return {
              threads: [
                commentThreadWireSchema.parse({
                  threadId: "thread-1",
                  resolved: reads.resolved,
                  createdAt: 1,
                  comments: [],
                  data: { createdByUserId: "user-1", quotedText: "quoted" },
                }),
              ],
            };
          },
        },
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "tok" }),
    );
    return spine.createRequester(mockLocalHostEntry);
  }

  /** Opens `artifact`; the lanes push `pushed` and no other comment record. */
  async function openRail(
    artifact: TestState["activeArtifact"],
    pushed: readonly EpicCommentThreadRecord[],
  ): Promise<OpenedStoreForTest> {
    testState.activeArtifactId = artifact === null ? null : "artifact-1";
    testState.activeArtifact = artifact;
    const lanes = createLaneSessionDriver({
      unaries: absentLaneUnaries(),
      onLanesOpened: null,
    });
    const opened = openStoreForTest({
      epicId: EPIC_ID,
      userId: "user-1",
      factories: lanes.factories,
      writeCommand: null,
    });
    handle = opened;
    lanes.serve(laneTask({ commentThreads: pushed }));
    render(
      <EpicSessionContext.Provider value={opened}>
        <EpicSessionHostClientContext.Provider value={commentsClient()}>
          <EpicLeftPanelRail
            epicId={EPIC_ID}
            tabId={TAB_ID}
            orientation="vertical"
          />
        </EpicSessionHostClientContext.Provider>
      </EpicSessionContext.Provider>,
    );
    await advance(0);
    return opened;
  }

  const spec = { kind: "spec", title: "Design doc" } as const;
  const file = (name: string, mediaType: string) =>
    ({
      kind: "file",
      title: name,
      relativePath: name,
      object: { mediaType },
    }) as const;
  const icon = () => screen.queryByTestId("epic-rail-comments");

  it.each([
    { what: "a Markdown artifact", artifact: spec },
    { what: "a PDF", artifact: file("report.pdf", "application/pdf") },
  ])(
    "shows for an open thread on $what and goes once it is resolved",
    async ({ artifact }) => {
      await openRail(artifact, []);
      expect(icon()).not.toBeNull();

      reads.resolved = true;
      await nextPoll();

      expect(icon()).toBeNull();
    },
  );

  it("takes an answer asked for after a disconnect over the records it kept", async () => {
    reads.resolved = true;
    const opened = await openRail(spec, [commentThread(false, 1)]);
    // Connected, the pushed record stands against the read's answer.
    expect(reads.count).toBe(1);
    expect(icon()).not.toBeNull();

    await advance(1);
    act(() => {
      opened.store.setState({ recordsTransportStatus: "reconnecting" });
    });
    expect(icon()).not.toBeNull();
    await nextPoll();

    expect(reads.count).toBe(2);
    expect(icon()).toBeNull();
  });

  it.each([
    {
      what: "a file that takes no comments",
      artifact: file("totals.xlsx", "application/vnd.ms-excel"),
    },
    { what: "no open artifact", artifact: null },
  ])("asks for no threads with $what", async ({ artifact }) => {
    await openRail(artifact, []);
    await advance(30_000);

    expect(reads.count).toBe(0);
    expect(icon()).toBeNull();
  });
});
