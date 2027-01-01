import "../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FirstCanvasFallback } from "../first-canvas-fallback";
import {
  FirstChatScope,
  FirstChatSurface,
  CalmChatWait,
} from "../first-chat-wait";
import { useFirstChatPending } from "../first-chat-pending";
import { MobileEpicTileView } from "@/components/epic-canvas/mobile/mobile-epic-tile-view";
import { MobileEmptyPaneLevel2 } from "@/components/epic-canvas/mobile/mobile-empty-pane-level2";
import { showTaskPanel } from "@/components/task-bots/task-panel/task-panel-open";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useMobileSwitcherStore } from "@/stores/epics/mobile-switcher-store";
import { useMobileHeaderStore } from "@/stores/layout/mobile-header-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  PaneSurfaceActivityContext,
  PaneVisibilityContext,
} from "@/components/epic-tabs/pane-visibility-context";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useSurfaceSyncStore } from "@/stores/sync/surface-sync-store";
import { useTileMinimapStore } from "@/stores/tile-minimap";
import type {
  ArtifactsSlice,
  ChatProjection,
  ChatsSlice,
  DeletedArtifactsSlice,
} from "@/stores/epics/open-epic/types";
import type { ChatMigrationSlice } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import {
  EMPTY_CHAT_RECORD_REFS,
  type ChatRecordRefs,
} from "@/stores/epics/open-epic/chat-record-refs";
import type { ArtifactRecordMode } from "@/stores/epics/open-epic/runtime/epic-runtime-projection";
import type { OccupiedWriteFields } from "@/stores/epics/open-epic/write-field-key";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
  TilePane,
} from "@/stores/epics/canvas/types";
import {
  installShellForm,
  SHELL_WIDTH_COLUMN_256,
  SHELL_WIDTH_TWO_TILES,
  type ShellFormHarness,
} from "../../../../__tests__/mobile-level2-form-harness";

const TAB_ID = "level2-tab";
const EPIC_ID = "epic-1";

// The Epic projection the tile body, the bar's title and the list read.
// This provider-less view fixture has no remote continuation to resolve.
vi.mock("@/hooks/chats/use-continued-chat", () => ({
  useReopenContinuedChatTab: () => false,
}));

vi.mock("@/lib/epic-selectors", () => ({
  useEpicArtifactRecords: () => [],
  useEpicTreeIndex: () => ({ nodeById: {} }),
  useEpicArtifact: (id: string) => ({ id }),
  useEpicChatRecordListAuthoritative: () => true,
  useEpicNodeHostId: () => null,
  useEpicChatRetraction: () => null,
  useEpicTabDisplayTitle: (node: { readonly name: string }) => ({
    display: node.name,
    saveable: node.name,
  }),
  useEpicLiveArtifactTitleGenerating: () => false,
  useEpicPermissionRole: () => "owner",
  useEpicSnapshotLoaded: () => true,
  useEpicShown: () => true,
  useEpicHostTransportStatus: () => "open",
  useEpicTitle: () => "Release train",
}));

// The tile body is the external seam; the probe counts how often it mounts.
const bodyMounts = vi.hoisted(() => ({ mounted: 0, unmounted: 0 }));
vi.mock("@/components/epic-canvas/renderers/epic-node-tile", () => ({
  EpicNodeTile: ({ node }: { readonly node: EpicCanvasTileRef }) => {
    useEffect(() => {
      bodyMounts.mounted += 1;
      return () => {
        bodyMounts.unmounted += 1;
      };
    }, []);
    return <div data-testid={`tile-${node.id}`} />;
  },
}));

vi.mock("@/components/epic-canvas/canvas/pane-opener", () => ({
  PaneOpener: () => <div data-testid="pane-opener" />,
}));
vi.mock("@/components/epic-canvas/canvas/tab-strip", () => ({
  TabIcon: () => <span data-testid="tab-icon" />,
  WorkerTabIcon: () => <span data-testid="tab-icon" />,
  TabStrip: () => null,
  DetailedViewMenuItem: () => null,
}));
vi.mock("@/components/epic-canvas/canvas/use-conversation-tab-title", () => ({
  useConversationTabTitle: () => null,
}));
vi.mock("@/components/epic-canvas/canvas/browser-tab-presentation", () => ({
  useBrowserTabPresentation: () => null,
}));

// The chat session is the external boundary; the bar's report is real.
vi.mock("@/hooks/chats/use-chat-stream-sync-state", () => ({
  useChatStreamSyncState: () => ({
    status: "reconnecting",
    hasContent: true,
    wake: () => undefined,
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

// The open task's raw state, which the bar reads to name a chat's kind (the
// sync indicator says Bot, Thread, Worker or Agent). No chat by default, so a chat the
// task does not hold keeps "Agent"; a test seeds `chats` to place one. Every
// slice the label and the bar read is here as the real store's empty state has
// it: the tile's label asks whether a chat is a bot's or a thread, which reads
// the artifacts, the deleted artifacts and the chat migration's result. The title
// asks whether a rename of its field is already out.
const taskState = vi.hoisted(
  (): {
    chats: ChatsSlice;
    chatRetractions: Record<string, never>;
    readonly chatsAhead: readonly [];
    readonly chatRecordRefs: ChatRecordRefs;
    artifacts: ArtifactsSlice;
    deletedArtifacts: DeletedArtifactsSlice;
    chatMigration: ChatMigrationSlice;
    occupiedWriteFields: OccupiedWriteFields;
    artifactRecordMode: ArtifactRecordMode;
  } => ({
    chats: { allIds: [], byId: {} },
    chatRetractions: {},
    chatsAhead: [],
    get chatRecordRefs() {
      return EMPTY_CHAT_RECORD_REFS;
    },
    artifacts: { allIds: [], byId: {} },
    deletedArtifacts: { allIds: [], byId: {} },
    chatMigration: {
      generation: null,
      seq: null,
      result: null,
      lastFinished: null,
      running: null,
    },
    occupiedWriteFields: {},
    // A whole list, which holds every artifact a tab may draw.
    artifactRecordMode: {
      pair: "state1",
      authorityEpoch: "epoch-1",
      replicaGeneration: 1,
      cycle: 1,
    },
  }),
);
const epicHandle = vi.hoisted(() => ({
  hostId: "host-A",
  wakeTransport: () => undefined,
  store: {
    getState: () => taskState,
    subscribe: () => () => undefined,
  },
}));
vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => epicHandle,
  useOpenEpicHandle: () => epicHandle,
}));

// The bar form's title renames through the open session; this suite is about
// where the bar and the sheet draw, so the rename seams answer inert.
vi.mock("@/hooks/epic/use-chat-write-route", () => ({
  useChatWriteRoute: () => "unavailable",
}));
vi.mock(
  "@/components/epic-canvas/canvas/use-rename-canvas-tab",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/canvas/use-rename-canvas-tab")
    >()),
    useRenameCanvasTab: () => () => undefined,
  }),
);
vi.mock("@/hooks/terminal/use-terminal-rename-for-mutation", () => ({
  useTerminalRenameFor: () => ({ mutate: () => undefined }),
}));

vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => ({ status: "reachable", hostLabel: "host-A" }),
  resolvedHostLabel: (r: { status: string; hostLabel: string | null }) =>
    r.status === "checking" ? null : r.hostLabel,
}));
vi.mock("@/hooks/host/use-host-directory-entry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-directory-entry")
  >()),
  useHostDirectoryEntry: () => null,
}));
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => null,
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useHostClient: () => null,
}));
// The owner of a tab opened by address is a host query, which this
// provider-less suite has no client for; no tab here was opened that way.
vi.mock("@/hooks/agent/use-agent-reference-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/agent/use-agent-reference-query")
  >()),
  useReconfirmedAddressOwner: () => null,
}));
vi.mock("@/components/epic-canvas/renderers/use-chat-tile-host-label", () => ({
  useChatTileHostLabel: () => null,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatList: () => ({
    data: undefined,
    isError: false,
    isPending: false,
    isFetching: false,
  }),
  useCloudChatHasCloudAuthorization: () => true,
  cloudChatListAuthorizesRecordSweep: () => false,
}));
vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/registries/chat-session-registry")
  >()),
  useExistingChatSessionHandle: () => null,
  useExistingChatSessionFatalClose: () => null,
}));

// Run the prepared focus mutation synchronously, as use-switcher-activate's
// suite does, so the real `openTile` seam and canvas store run.
vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation:
    () => (_epicId: string, _tabId: string, prepare: () => unknown) => {
      prepare();
    },
}));
vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "dark", themePreset: "neutral" }),
}));
// Whether the window keeps the desktop's own menus, which leaves the phone
// header undrawn.
const desktopChrome = vi.hoisted(() => ({ menus: false }));
vi.mock("@/components/layout/header/use-desktop-menu-bar-active", () => ({
  useDesktopMenuBarActive: () => desktopChrome.menus,
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => true,
  isMobileViewport: () => true,
}));

// Category bodies need the epic projection; the artifacts body (the first
// category) is a row whose tap
// goes through the REAL `useSwitcherActivate`, the rest render nothing.
vi.mock("@/components/epic-canvas/mobile/switcher-artifacts-list", async () => {
  const { useSwitcherActivate } =
    await import("@/components/epic-canvas/mobile/use-switcher-activate");
  return {
    SwitcherArtifactsList: (props: {
      readonly tabId: string;
      readonly onClose: () => void;
    }) => {
      const activate = useSwitcherActivate(props.tabId, props.onClose);
      return (
        <button
          type="button"
          onClick={() =>
            activate(() => ({
              id: "spec-2",
              instanceId: "unused",
              type: "spec",
              name: "Spec 2",
              hostId: "host-A",
            }))
          }
        >
          Open Spec 2
        </button>
      );
    },
  };
});
vi.mock("@/components/epic-canvas/mobile/switcher-terminals-list", () => ({
  SwitcherTerminalsList: () => null,
}));
vi.mock("@/components/epic-canvas/mobile/switcher-browsers-list", () => ({
  SwitcherBrowsersList: () => null,
}));
vi.mock("@/components/epic-canvas/mobile/switcher-simulators-list", () => ({
  SwitcherSimulatorsList: () => null,
}));
vi.mock("@/components/epic-canvas/mobile/switcher-comments-list", () => ({
  SwitcherCommentsList: () => null,
}));
vi.mock("@/components/epic-canvas/mobile/switcher-panel-embed", () => ({
  SwitcherPanelEmbed: () => null,
}));
// The panel drawer's contents read the task; whether the drawer is drawn does not.
vi.mock(
  "@/components/task-bots/task-panel/task-panel",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/task-panel/task-panel")
    >()),
    TaskPanel: () => <div data-testid="task-panel" />,
    TaskPanelLoading: () => null,
  }),
);

// File Tree is off in the shipped layout, so the switcher does not list it.
const CATEGORY_TABS = [
  "mobile-switcher-tab-artifacts",
  "mobile-switcher-tab-terminals",
  "mobile-switcher-tab-browsers",
  "mobile-switcher-tab-simulators",
  "mobile-switcher-tab-git-diff",
  "mobile-switcher-tab-pull-requests",
  "mobile-switcher-tab-sharing",
  "mobile-switcher-tab-comments",
];

const SPEC_1: EpicCanvasTileRef = {
  id: "spec-1",
  instanceId: "inst-1",
  type: "spec",
  name: "Spec 1",
  hostId: "host-A",
};
const SPEC_2: EpicCanvasTileRef = {
  id: "spec-2",
  instanceId: "inst-2",
  type: "spec",
  name: "Spec 2",
  hostId: "host-A",
};
const FILE: EpicCanvasTileRef = {
  id: "file-1",
  instanceId: "inst-file",
  type: "workspace-file",
  name: "main.ts",
  hostId: "host-A",
  workspacePath: "/ws",
  filePath: "/ws/main.ts",
};
const CHAT: EpicCanvasTileRef = {
  id: "chat-1",
  instanceId: "inst-chat",
  type: "chat",
  name: "A chat",
  hostId: "host-A",
};

function taskChat(id: string, parentId: string | null): ChatProjection {
  return {
    id,
    title: "A chat",
    parentId,
    parentKind: parentId === null ? "none" : "chat",
    createdAt: 1,
    updatedAt: 1,
    userId: null,
    ownedByViewer: true,
    hostId: "host-A",
    isTitleEditedByUser: false,
    docResident: false,
    pendingMove: false,
    settings: null,
    archivedAt: null,
  };
}

function seed(
  tiles: ReadonlyArray<EpicCanvasTileRef>,
  active: string | null,
): void {
  const root: TilePane = {
    kind: "pane",
    id: "pane-A",
    tabInstanceIds: tiles.map((tile) => tile.instanceId),
    activeTabId: active,
    previewTabId: null,
    activationHistory: active === null ? [] : [active],
  };
  const canvas: EpicCanvasState = {
    root,
    activePaneId: "pane-A",
    tilesByInstanceId: Object.fromEntries(
      tiles.map((tile) => [tile.instanceId, tile]),
    ),
    sizesByGroupId: {},
  };
  useEpicCanvasStore.setState({
    tabsById: { [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name: "Epic 1" } },
    canvasByTabId: { [TAB_ID]: canvas },
    // The open pipeline places into the task on screen only.
    activeTabId: TAB_ID,
  });
}

function showTile(instanceId: string): void {
  act(() => {
    useEpicCanvasStore
      .getState()
      .prepareSetActiveTileTabFocusTarget(TAB_ID, "pane-A", instanceId);
  });
}

function categoryTabs(scope: HTMLElement): ReadonlyArray<string | null> {
  return within(scope)
    .getAllByRole("tab")
    .map((tab) => tab.getAttribute("data-testid"));
}

function renderView() {
  return render(<MobileEpicTileView epicId={EPIC_ID} tabId={TAB_ID} />);
}

function presentEpicTab(): void {
  const ref = { kind: "epic" as const, id: TAB_ID };
  useTabsStore.setState({
    items: [{ kind: "tab" as const, id: `tab:epic:${TAB_ID}`, ref }],
    activeItemId: `tab:epic:${TAB_ID}`,
    stripOrder: [ref],
  });
}

function sheetOpen(): boolean {
  return useMobileSwitcherStore.getState().openTabId === TAB_ID;
}

const MINIMAP_SNAPSHOT = {
  items: [{ key: "a", label: "First", level: 1 as const }],
  currentIndex: 0,
};

function registerMinimap(tileInstanceId: string): void {
  useTileMinimapStore.getState().registerTarget({
    tileInstanceId,
    adapter: {
      title: "Messages",
      getSnapshot: () => MINIMAP_SNAPSHOT,
      subscribe: () => () => undefined,
      select: () => undefined,
    },
  });
}

describe("<MobileEpicTileView /> level 2 forms", () => {
  let shell: ShellFormHarness;

  beforeEach(() => {
    bodyMounts.mounted = 0;
    bodyMounts.unmounted = 0;
    taskState.chats = { allIds: [], byId: {} };
    shell = installShellForm(SHELL_WIDTH_COLUMN_256);
    seed([SPEC_1, SPEC_2, FILE, CHAT], "inst-1");
  });
  afterEach(() => {
    cleanup();
    shell.dispose();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    desktopChrome.menus = false;
    useMobileTaskPanelStore.setState({ openTabId: null });
    useMobileHeaderStore.getState().frontTabSlot?.remove();
    useMobileHeaderStore.setState(useMobileHeaderStore.getInitialState(), true);
    useMobileSwitcherStore.setState({ openTabId: null, mountCountByTabId: {} });
    useLeftPanelStore.setState({
      activePanelIdByTabId: {},
      commentsPanelRevealedByTabId: {},
    });
    useSurfaceSyncStore.setState({ entries: {} });
    useTileMinimapStore.setState({
      targetsByTileInstanceId: {},
      nextRegistrationId: 1,
    });
  });

  describe("the pane header", () => {
    it("opens the task drawer from Switch tab", async () => {
      const user = userEvent.setup();
      presentEpicTab();
      renderView();
      const header = screen.getByTestId("mobile-tile-pane-header");
      expect(screen.queryByTestId("mobile-task-panel-drawer")).toBeNull();
      await user.click(
        within(header).getByRole("button", { name: "Switch tab" }),
      );
      expect(
        await screen.findByTestId("mobile-task-panel-drawer"),
      ).not.toBeNull();
      expect(useMobileTaskPanelStore.getState().openedFrom).toBe("primary");
      expect(screen.queryByTestId("mobile-tab-switcher-sheet")).toBeNull();
    });

    it("opens the task drawer from the tile's name too", async () => {
      const user = userEvent.setup();
      presentEpicTab();
      renderView();
      await user.click(screen.getByTestId("mobile-tile-title-trigger"));
      expect(
        await screen.findByTestId("mobile-task-panel-drawer"),
      ).not.toBeNull();
      expect(useMobileTaskPanelStore.getState().openedFrom).toBe("primary");
    });

    it("closes the task drawer with Escape", async () => {
      const user = userEvent.setup();
      presentEpicTab();
      renderView();
      await user.click(screen.getByRole("button", { name: "Switch tab" }));
      expect(screen.getByTestId("mobile-task-panel-drawer")).not.toBeNull();
      fireEvent.keyDown(document, { key: "Escape" });
      expect(screen.queryByTestId("mobile-task-panel-drawer")).toBeNull();
      expect(useMobileTaskPanelStore.getState().openedFrom).toBeNull();
    });

    it("offers no Split where a second tile has no room", () => {
      renderView();
      expect(screen.queryByTestId("mobile-tile-split")).toBeNull();
    });
  });

  describe("the Split", () => {
    beforeEach(() =>
      shell.set({ width: SHELL_WIDTH_TWO_TILES, portrait: false }),
    );

    it("fills the second pane with the list, and a row reads beside the first and ends it", async () => {
      const user = userEvent.setup();
      renderView();
      await user.click(screen.getByTestId("mobile-tile-split"));
      const chooser = screen.getByTestId("mobile-tile-chooser");
      expect(within(chooser).getByText("Choose a tile")).not.toBeNull();
      expect(categoryTabs(chooser)).toEqual(CATEGORY_TABS);
      expect(screen.queryByTestId("mobile-tile-split")).toBeNull();

      await user.click(
        within(chooser).getByRole("button", { name: "Open Spec 2" }),
      );

      const second = screen.getByTestId("mobile-epic-second-tile");
      expect(within(second).getByTestId("tile-spec-2")).not.toBeNull();
      expect(
        within(screen.getByTestId("mobile-epic-tile-view")).getByTestId(
          "tile-spec-1",
        ),
      ).not.toBeNull();
      expect(screen.queryByTestId("mobile-tile-chooser")).toBeNull();
    });

    it("opens the one task drawer, not a Switch tab sheet, from the engaged second pane", async () => {
      const user = userEvent.setup();
      presentEpicTab();
      renderView();
      await user.click(screen.getByTestId("mobile-tile-split"));
      await user.click(
        within(screen.getByTestId("mobile-tile-chooser")).getByRole("button", {
          name: "Open Spec 2",
        }),
      );
      const second = screen.getByTestId("mobile-epic-second-tile");
      await user.click(within(second).getByTestId("tile-spec-2"));
      act(() => useMobileSwitcherStore.getState().swipeOpenByTabId[TAB_ID]?.());
      expect(screen.getAllByTestId("mobile-task-panel-drawer")).toHaveLength(1);
      expect(screen.queryByTestId("mobile-tab-switcher-sheet")).toBeNull();
      expect(sheetOpen()).toBe(false);
    });

    it("closes from its header without a pick", async () => {
      const user = userEvent.setup();
      renderView();
      await user.click(screen.getByTestId("mobile-tile-split"));
      await user.click(screen.getByRole("button", { name: "Close this side" }));
      expect(screen.queryByTestId("mobile-tile-chooser")).toBeNull();
      expect(screen.queryByTestId("mobile-epic-second-tile")).toBeNull();
      expect(screen.getByTestId("mobile-tile-split")).not.toBeNull();
    });
  });

  describe("the pane form's task drawer", () => {
    it("opens from the task panel action", () => {
      presentEpicTab();
      renderView();
      expect(screen.queryByTestId("mobile-task-panel-drawer")).toBeNull();

      act(() => showTaskPanel(EPIC_ID, "bots", null));

      expect(screen.getAllByTestId("mobile-task-panel-drawer")).toHaveLength(1);
    });

    it("keeps both waiting slots when two chats come from one saved pane", () => {
      presentEpicTab();
      shell.set({ width: SHELL_WIDTH_TWO_TILES, portrait: false });
      const second = { ...CHAT, instanceId: "inst-other", id: "other" };
      seed([CHAT, second], CHAT.instanceId);
      useEpicCanvasStore.setState({
        mobileSecondaryTileByTabId: {
          [TAB_ID]: { instanceId: second.instanceId, transient: false },
        },
      });
      function Panel() {
        return (
          <span>
            {useFirstChatPending(EPIC_ID, TAB_ID)
              ? "waiting panel"
              : "released panel"}
          </span>
        );
      }
      function tree(live: boolean) {
        return (
          <FirstChatScope epicId={EPIC_ID} tabId={TAB_ID} enabled>
            <Panel />
            {live ? (
              <MobileEpicTileView epicId={EPIC_ID} tabId={TAB_ID} />
            ) : (
              <FirstCanvasFallback />
            )}
            <FirstChatSurface instanceId={CHAT.instanceId}>
              <CalmChatWait />
            </FirstChatSurface>
            <FirstChatSurface instanceId={second.instanceId}>
              <CalmChatWait />
            </FirstChatSurface>
          </FirstChatScope>
        );
      }
      const view = render(tree(false));
      expect(screen.getAllByText("Loading conversation…")).toHaveLength(2);
      expect(screen.getByText("waiting panel")).toBeTruthy();
      view.rerender(tree(true));
      expect(screen.getAllByTestId("first-chat-cover")).toHaveLength(2);
      expect(screen.getByText("waiting panel")).toBeTruthy();
    });

    it("mounts one drawer when both tile slots are showing", async () => {
      const user = userEvent.setup();
      presentEpicTab();
      shell.set({ width: SHELL_WIDTH_TWO_TILES, portrait: false });
      renderView();
      await user.click(screen.getByTestId("mobile-tile-split"));
      await user.click(
        within(screen.getByTestId("mobile-tile-chooser")).getByRole("button", {
          name: "Open Spec 2",
        }),
      );
      expect(screen.getByTestId("mobile-epic-second-tile")).not.toBeNull();

      act(() => showTaskPanel(EPIC_ID, "bots", null));

      expect(screen.getAllByTestId("mobile-task-panel-drawer")).toHaveLength(1);
    });

    it("opens from the tile button with its pane recorded as the source", async () => {
      const user = userEvent.setup();
      presentEpicTab();
      shell.set({ width: SHELL_WIDTH_TWO_TILES, portrait: false });
      renderView();
      await user.click(screen.getByTestId("mobile-tile-split"));
      await user.click(
        within(screen.getByTestId("mobile-tile-chooser")).getByRole("button", {
          name: "Open Spec 2",
        }),
      );
      const second = screen.getByTestId("mobile-epic-second-tile");
      await user.click(within(second).getByTestId("mobile-tile-switch-button"));
      expect(screen.getAllByTestId("mobile-task-panel-drawer")).toHaveLength(1);
      expect(useMobileTaskPanelStore.getState().openedFrom).toBe("secondary");
      expect(screen.queryByTestId("mobile-tab-switcher-sheet")).toBeNull();
    });

    it("keeps the right pane's drawer through a left tile change and closes it when the right tile changes", async () => {
      const user = userEvent.setup();
      presentEpicTab();
      shell.set({ width: SHELL_WIDTH_TWO_TILES, portrait: false });
      renderView();
      await user.click(screen.getByTestId("mobile-tile-split"));
      await user.click(
        within(screen.getByTestId("mobile-tile-chooser")).getByRole("button", {
          name: "Open Spec 2",
        }),
      );
      await user.click(
        within(screen.getByTestId("mobile-epic-second-tile")).getByTestId(
          "mobile-tile-switch-button",
        ),
      );

      showTile("inst-chat");
      expect(screen.getByTestId("mobile-task-panel-drawer")).not.toBeNull();
      expect(useMobileTaskPanelStore.getState().openedFrom).toBe("secondary");

      act(() => {
        useEpicCanvasStore.getState().setMobileSecondaryTile(TAB_ID, {
          instanceId: "inst-file",
          transient: false,
        });
      });
      expect(screen.queryByTestId("mobile-task-panel-drawer")).toBeNull();
      expect(useMobileTaskPanelStore.getState().openedFrom).toBeNull();
    });

    it("clears the second pane target when the drawer closes", async () => {
      const user = userEvent.setup();
      presentEpicTab();
      shell.set({ width: SHELL_WIDTH_TWO_TILES, portrait: false });
      renderView();
      await user.click(screen.getByTestId("mobile-tile-split"));
      await user.click(
        within(screen.getByTestId("mobile-tile-chooser")).getByRole("button", {
          name: "Open Spec 2",
        }),
      );
      const second = screen.getByTestId("mobile-epic-second-tile");
      await user.click(within(second).getByTestId("mobile-tile-switch-button"));
      expect(screen.getByTestId("mobile-task-panel-drawer")).not.toBeNull();

      fireEvent.keyDown(document, { key: "Escape" });

      expect(useMobileTaskPanelStore.getState().openedFrom).toBeNull();
      expect(screen.queryByTestId("mobile-task-panel-drawer")).toBeNull();
    });

    it("clears the right pane target on rotation and does not restore the drawer when landscape returns", async () => {
      const user = userEvent.setup();
      presentEpicTab();
      shell.set({ width: SHELL_WIDTH_TWO_TILES, portrait: false });
      renderView();
      await user.click(screen.getByTestId("mobile-tile-split"));
      await user.click(
        within(screen.getByTestId("mobile-tile-chooser")).getByRole("button", {
          name: "Open Spec 2",
        }),
      );
      await user.click(
        within(screen.getByTestId("mobile-epic-second-tile")).getByTestId(
          "mobile-tile-switch-button",
        ),
      );
      expect(useMobileTaskPanelStore.getState()).toMatchObject({
        openTabId: TAB_ID,
        openedFrom: "secondary",
      });

      shell.set({ width: SHELL_WIDTH_COLUMN_256, portrait: true });

      expect(useMobileTaskPanelStore.getState()).toMatchObject({
        openTabId: null,
        openedFrom: null,
      });
      expect(screen.queryByTestId("mobile-task-panel-drawer")).toBeNull();

      shell.set({ width: SHELL_WIDTH_TWO_TILES, portrait: false });

      expect(screen.queryByTestId("mobile-task-panel-drawer")).toBeNull();
      expect(useMobileTaskPanelStore.getState()).toMatchObject({
        openTabId: null,
        openedFrom: null,
      });
    });

    it("clears the right pane target when that pane closes", async () => {
      const user = userEvent.setup();
      presentEpicTab();
      shell.set({ width: SHELL_WIDTH_TWO_TILES, portrait: false });
      renderView();
      await user.click(screen.getByTestId("mobile-tile-split"));
      await user.click(
        within(screen.getByTestId("mobile-tile-chooser")).getByRole("button", {
          name: "Open Spec 2",
        }),
      );
      await user.click(
        within(screen.getByTestId("mobile-epic-second-tile")).getByTestId(
          "mobile-tile-switch-button",
        ),
      );

      act(() => {
        useEpicCanvasStore.getState().setMobileSecondaryTile(TAB_ID, null);
      });

      expect(useMobileTaskPanelStore.getState()).toMatchObject({
        openTabId: null,
        openedFrom: null,
      });
      expect(screen.queryByTestId("mobile-task-panel-drawer")).toBeNull();
    });

    it("clears the previous task's target and opens the next task from a swipe", async () => {
      const user = userEvent.setup();
      const otherTabId = "other-level2-tab";
      const otherEpicId = "epic-2";
      const firstRef = { kind: "epic" as const, id: TAB_ID };
      const otherRef = { kind: "epic" as const, id: otherTabId };
      const otherItemId = `tab:epic:${otherTabId}`;
      const otherCanvas: EpicCanvasState = {
        root: {
          kind: "pane",
          id: "pane-B",
          tabInstanceIds: [],
          activeTabId: null,
          previewTabId: null,
          activationHistory: [],
        },
        activePaneId: "pane-B",
        tilesByInstanceId: {},
        sizesByGroupId: {},
      };
      useEpicCanvasStore.setState((state) => ({
        tabsById: {
          ...state.tabsById,
          [otherTabId]: {
            tabId: otherTabId,
            epicId: otherEpicId,
            name: "Epic 2",
          },
        },
        canvasByTabId: {
          ...state.canvasByTabId,
          [otherTabId]: otherCanvas,
        },
      }));
      useTabsStore.setState({
        items: [
          { kind: "tab", id: `tab:epic:${TAB_ID}`, ref: firstRef },
          { kind: "tab", id: otherItemId, ref: otherRef },
        ],
        activeItemId: `tab:epic:${TAB_ID}`,
        stripOrder: [firstRef, otherRef],
      });

      const taskViews = (activeTabId: string) => {
        const firstActivity = {
          visible: activeTabId === TAB_ID,
          focused: activeTabId === TAB_ID,
        };
        const otherActivity = {
          visible: activeTabId === otherTabId,
          focused: activeTabId === otherTabId,
        };
        return (
          <>
            <PaneSurfaceActivityContext.Provider value={firstActivity}>
              <PaneVisibilityContext.Provider value={firstActivity.visible}>
                <MobileEpicTileView epicId={EPIC_ID} tabId={TAB_ID} />
              </PaneVisibilityContext.Provider>
            </PaneSurfaceActivityContext.Provider>
            <PaneSurfaceActivityContext.Provider value={otherActivity}>
              <PaneVisibilityContext.Provider value={otherActivity.visible}>
                <MobileEpicTileView epicId={otherEpicId} tabId={otherTabId} />
              </PaneVisibilityContext.Provider>
            </PaneSurfaceActivityContext.Provider>
          </>
        );
      };
      const { rerender } = render(taskViews(TAB_ID));
      shell.set({ width: SHELL_WIDTH_TWO_TILES, portrait: false });
      await user.click(screen.getByTestId("mobile-tile-split"));
      const firstChooser = screen.getAllByTestId("mobile-tile-chooser")[0];
      await user.click(
        within(firstChooser).getByRole("button", { name: "Open Spec 2" }),
      );
      await user.click(
        within(screen.getByTestId("mobile-epic-second-tile")).getByTestId(
          "mobile-tile-switch-button",
        ),
      );
      expect(useMobileTaskPanelStore.getState()).toMatchObject({
        openTabId: TAB_ID,
        openedFrom: "secondary",
      });

      act(() => {
        useTabsStore.setState({ activeItemId: otherItemId });
      });
      rerender(taskViews(otherTabId));

      expect(useMobileTaskPanelStore.getState()).toMatchObject({
        openTabId: null,
        openedFrom: null,
      });
      act(() =>
        useMobileSwitcherStore.getState().swipeOpenByTabId[otherTabId]?.(),
      );

      expect(useMobileTaskPanelStore.getState()).toMatchObject({
        openTabId: otherTabId,
        openedFrom: null,
      });
      expect(screen.getAllByTestId("mobile-task-panel-drawer")).toHaveLength(1);
    });
  });

  it("keeps the minimap button and the chat stream's report in the pane form", () => {
    seed([SPEC_1, CHAT], "inst-chat");
    registerMinimap("inst-chat");
    renderView();
    expect(screen.getByTestId("content-minimap-button")).not.toBeNull();
    const published = Object.values(
      useSurfaceSyncStore.getState().entries,
    ).find((entry) => entry.key === "chat:host-A:chat-1");
    expect(published?.spell.syncing).toBe(true);
    // The task holds no row for this chat, so its kind is not settled.
    expect(published?.label).toBe("Agent");
  });

  it("names the chat stream's report Bot for a top-level chat of the task", () => {
    taskState.chats = {
      allIds: ["chat-1"],
      byId: { "chat-1": taskChat("chat-1", null) },
    };
    seed([SPEC_1, CHAT], "inst-chat");
    renderView();
    const published = Object.values(
      useSurfaceSyncStore.getState().entries,
    ).find((entry) => entry.key === "chat:host-A:chat-1");
    expect(published?.label).toBe("Bot");
  });

  it("names the chat stream's report Worker for a chat under another chat", () => {
    taskState.chats = {
      allIds: ["parent-1", "chat-1"],
      byId: {
        "parent-1": taskChat("parent-1", null),
        "chat-1": taskChat("chat-1", "parent-1"),
      },
    };
    seed([SPEC_1, CHAT], "inst-chat");
    renderView();
    const published = Object.values(
      useSurfaceSyncStore.getState().entries,
    ).find((entry) => entry.key === "chat:host-A:chat-1");
    expect(published?.label).toBe("Worker");
  });

  it("names the chat stream's report Thread for a stated thread", () => {
    taskState.chats = {
      allIds: ["chat-1"],
      byId: { "chat-1": { ...taskChat("chat-1", null), chatKind: "thread" } },
    };
    seed([SPEC_1, CHAT], "inst-chat");
    renderView();
    const published = Object.values(
      useSurfaceSyncStore.getState().entries,
    ).find((entry) => entry.key === "chat:host-A:chat-1");
    expect(published?.label).toBe("Thread");
  });

  it("keeps one mount of the tile body across a pane and bar flip", () => {
    renderView();
    expect(screen.getByTestId("mobile-tile-pane-header")).not.toBeNull();
    shell.set({ width: SHELL_WIDTH_COLUMN_256, portrait: true });
    expect(screen.queryByTestId("mobile-tile-pane-header")).toBeNull();
    shell.set({ width: SHELL_WIDTH_COLUMN_256, portrait: false });
    expect(bodyMounts.mounted).toBe(1);
    expect(bodyMounts.unmounted).toBe(0);
    expect(screen.getByTestId("tile-spec-1")).not.toBeNull();
  });

  describe("off the installed app", () => {
    it("keeps the bar at a 750 window, with no sheet of its own: the task's drawer is the list", () => {
      setPhoneLayoutOnly(false);
      renderView();
      expect(screen.queryByTestId("mobile-tile-pane-header")).toBeNull();
      expect(screen.queryByTestId("mobile-tile-split")).toBeNull();
      act(() => useMobileSwitcherStore.getState().setOpen(TAB_ID, true));
      expect(screen.queryByTestId("mobile-tab-switcher-sheet")).toBeNull();
    });
  });

  describe("the bar form with the phone header active", () => {
    it("draws the tile bar row under the header and registers no front tab in the header store", () => {
      shell.set({ width: SHELL_WIDTH_COLUMN_256, portrait: true });
      desktopChrome.menus = false;
      const frontTabSlot = document.createElement("div");
      document.body.append(frontTabSlot);
      useMobileHeaderStore.setState({ frontTabSlot });
      const ref = { kind: "epic" as const, id: TAB_ID };
      useTabsStore.setState({
        items: [{ kind: "tab" as const, id: `tab:epic:${TAB_ID}`, ref }],
        activeItemId: `tab:epic:${TAB_ID}`,
        stripOrder: [ref],
      });

      renderView();

      const bar = screen.getByTestId("mobile-current-tile-bar");
      expect(
        within(bar).getByTestId("mobile-current-tile-title").textContent,
      ).toBe(SPEC_1.name);
      expect(useMobileHeaderStore.getState().frontTabTabIds.has(TAB_ID)).toBe(
        false,
      );
      expect(screen.queryByTestId("mobile-front-tab")).toBeNull();
      expect(screen.queryByTestId("mobile-task-panel-drawer")).toBeNull();

      act(() => useMobileTaskPanelStore.getState().setOpen(TAB_ID, true));

      expect(screen.getAllByTestId("mobile-task-panel-drawer")).toHaveLength(1);
    });
  });

  describe("the task's drawer under the desktop chrome", () => {
    it("is drawn by the tile bar, so a swipe or a comment tap has a drawer to open", () => {
      setPhoneLayoutOnly(false);
      desktopChrome.menus = true;
      const ref = { kind: "epic" as const, id: TAB_ID };
      useTabsStore.setState({
        items: [{ kind: "tab" as const, id: `tab:epic:${TAB_ID}`, ref }],
        activeItemId: `tab:epic:${TAB_ID}`,
        stripOrder: [ref],
      });
      renderView();
      expect(screen.queryByTestId("mobile-task-panel-drawer")).toBeNull();

      act(() => useMobileTaskPanelStore.getState().setOpen(TAB_ID, true));

      expect(screen.getByTestId("mobile-task-panel-drawer")).not.toBeNull();
    });
  });

  describe("<MobileEmptyPaneLevel2 />", () => {
    function renderEmpty() {
      return render(
        <MobileEmptyPaneLevel2 epicId={EPIC_ID} tabId={TAB_ID}>
          <div data-testid="child" />
        </MobileEmptyPaneLevel2>,
      );
    }

    it("fills the pane with the list, with nothing to close, in place of its children", () => {
      renderEmpty();
      const chooser = screen.getByTestId("mobile-tile-chooser");
      expect(categoryTabs(chooser)).toEqual(CATEGORY_TABS);
      expect(screen.queryByTestId("child")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Close this side" }),
      ).toBeNull();
    });

    it("registers the task drawer for an edge swipe with no tile open", () => {
      presentEpicTab();
      renderEmpty();

      act(() => useMobileSwitcherStore.getState().swipeOpenByTabId[TAB_ID]?.());

      expect(useMobileTaskPanelStore.getState().openTabId).toBe(TAB_ID);
      expect(screen.getAllByTestId("mobile-task-panel-drawer")).toHaveLength(1);
    });

    it("renders just the children and the task's drawer at bar", () => {
      shell.set({ width: SHELL_WIDTH_COLUMN_256, portrait: true });
      const ref = { kind: "epic" as const, id: TAB_ID };
      useTabsStore.setState({
        items: [{ kind: "tab" as const, id: `tab:epic:${TAB_ID}`, ref }],
        activeItemId: `tab:epic:${TAB_ID}`,
        stripOrder: [ref],
      });
      const { container } = renderEmpty();
      expect(screen.getByTestId("child").parentElement).toBe(container);
      expect(screen.queryByTestId("mobile-tile-chooser")).toBeNull();
      act(() => useMobileTaskPanelStore.getState().setOpen(TAB_ID, true));
      expect(screen.getByTestId("mobile-task-panel-drawer")).not.toBeNull();
      expect(screen.queryByTestId("mobile-tab-switcher-sheet")).toBeNull();
    });

    it("closes the task's panel once another task is on screen, and opens none over it", () => {
      const otherTabId = "other-task-tab";
      const tabItem = (tabId: string) => ({
        kind: "tab" as const,
        id: `tab:epic:${tabId}`,
        ref: { kind: "epic" as const, id: tabId },
      });
      useTabsStore.setState({
        items: [tabItem(TAB_ID), tabItem(otherTabId)],
        activeItemId: tabItem(TAB_ID).id,
        stripOrder: [tabItem(TAB_ID).ref, tabItem(otherTabId).ref],
      });
      shell.set({ width: SHELL_WIDTH_COLUMN_256, portrait: true });
      renderEmpty();
      act(() => useMobileTaskPanelStore.getState().setOpen(TAB_ID, true));
      expect(screen.getByTestId("mobile-task-panel-drawer")).not.toBeNull();

      // A task kept mounted behind the one on screen keeps its empty view.
      act(() => {
        useTabsStore.setState({ activeItemId: tabItem(otherTabId).id });
      });

      expect(screen.queryByTestId("mobile-task-panel-drawer")).toBeNull();
      expect(useMobileTaskPanelStore.getState().openTabId).toBeNull();
    });
  });
});
