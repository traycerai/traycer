/**
 * A task with a fixed chat shown side by side with another: the chat keeps its
 * pane and every other pane is drawn as one strip to its right. Over the real
 * surface, canvas and store; only tile bodies and the task's panel are faked.
 */
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { TileCanvas } from "@/components/epic-canvas/canvas/tile-canvas";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicSurface } from "@/components/epic-tabs/epic-surface";
import { TabSurfaceActivityProvider } from "@/components/layout/tab-surface-activity";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  group,
  pane,
  SPEC_A,
  SPEC_B,
  TEST_HOST_ID,
  TICKET_C,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import { useTabsStore } from "@/stores/tabs/store";

vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  isMobileViewport: () => false,
  useIsMobileViewport: () => false,
}));

vi.mock("@tanstack/react-router", () => ({
  useRouterState: () => false,
  useMatch: () => undefined,
  useNavigate: () => () => Promise.resolve(),
  useRouter: () => undefined,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

vi.mock("@/providers/epic-session-provider", () => ({
  EpicSessionProvider: (props: { readonly children: ReactNode }) => (
    <>{props.children}</>
  ),
}));

vi.mock("@/components/epic-canvas/renderers/browser-sessions-provider", () => ({
  BrowserSessionsProvider: (props: { readonly children: ReactNode }) => (
    <>{props.children}</>
  ),
}));

vi.mock(
  "@/components/epic-canvas/renderers/simulator-catalog-provider",
  () => ({
    SimulatorCatalogProvider: (props: { readonly children: ReactNode }) => (
      <>{props.children}</>
    ),
  }),
);

vi.mock("@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree", () => ({
  ArtifactFolderActivationBridge: () => null,
}));

vi.mock("@/components/epic-canvas/pip/agent-browser-pip", () => ({
  AgentBrowserPip: () => null,
}));

vi.mock("@/components/task-bots/bot-settings-dialog", () => ({
  BotSettingsDialogMount: () => null,
}));

vi.mock("@/components/epic-canvas/renderers/change-host-dialog-mount", () => ({
  ChangeHostDialogMount: () => null,
}));

vi.mock("@/components/epic-canvas/epic-route-session-body", () => ({
  EpicRouteSessionBody: (props: {
    readonly epicId: string;
    readonly tabId: string;
  }) => (
    <SnapshotLoadingProvider
      value={{ snapshotLoaded: true, snapshotFetchError: null }}
    >
      <TileCanvas epicId={props.epicId} tabId={props.tabId} />
    </SnapshotLoadingProvider>
  ),
}));

vi.mock("@/components/epic-canvas/sidebar/epic-sidebar-column", () => ({
  EpicSidebarColumn: () => null,
}));

vi.mock("@/components/task-bots/task-panel/task-panel", () => ({
  TaskPanel: () => null,
  TaskPanelLoading: () => null,
}));

vi.mock("@/components/sandboxes/pending-sandbox-sends", () => ({
  PendingSandboxSendStrip: () => null,
}));

// A blank tab's body: the opener, which needs the command palette's providers.
vi.mock("@/components/epic-canvas/canvas/pane-opener", () => ({
  PaneOpener: () => null,
}));

vi.mock("@/components/epic-canvas/renderers/epic-node-tile", () => ({
  EpicNodeTile: (props: {
    readonly node: EpicCanvasTileRef;
    readonly isActive: boolean;
  }) => (
    <div data-testid={`body-${props.node.id}`} data-active={props.isActive} />
  ),
}));

vi.mock("@/components/epic-canvas/surface-host/tile-surface-slot", () => ({
  TileSurfaceSlot: (props: {
    readonly node: EpicCanvasTileRef;
    readonly canvasPaneActive: boolean;
  }) => (
    <div
      data-testid={`body-${props.node.id}`}
      data-active={props.canvasPaneActive}
    />
  ),
}));

// A body is only ever active for a person whose role in the task is known.
vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicPermissionRole: () => "editor",
}));

const EPIC_ID = "epic-sbs-fixed";
const TAB_ID = "tab-sbs-fixed";

const CHAT: EpicCanvasTileRef = {
  type: "chat",
  id: "chat-tracy",
  instanceId: "chat-tracy-tile",
  name: "Tracy",
  hostId: TEST_HOST_ID,
};

const TILES = Object.fromEntries(
  [CHAT, SPEC_A, SPEC_B, TICKET_C].map((tile) => [tile.instanceId, tile]),
);

function canvasWithFixedChat(): EpicCanvasState {
  return {
    root: group("g-root", "horizontal", [
      { ...pane("p-chat", [CHAT.instanceId]), role: "bots", fixed: true },
      pane("p-one", [SPEC_A.instanceId, SPEC_B.instanceId]),
      pane("p-two", [TICKET_C.instanceId]),
    ]),
    activePaneId: "p-one",
    tilesByInstanceId: TILES,
    sizesByGroupId: { "g-root": [0.5, 0.3, 0.2] },
  };
}

function canvas(): EpicCanvasState {
  const current = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
  if (current === undefined) throw new Error("expected a canvas");
  return current;
}

function showSideBySide(): void {
  useTabsStore.setState({
    items: [
      {
        kind: "split",
        id: "split-1",
        left: { kind: "tab", ref: { kind: "epic", id: TAB_ID } },
        right: { kind: "tab", ref: { kind: "epic", id: "tab-other" } },
        focusedSide: "left",
        routeBackingSide: "left",
        leftRatio: 0.5,
      },
    ],
    activeItemId: "split-1",
  });
}

function showAlone(): void {
  useTabsStore.setState({
    items: [
      {
        kind: "tab",
        id: `tab:epic:${TAB_ID}`,
        ref: { kind: "epic", id: TAB_ID },
      },
    ],
    activeItemId: `tab:epic:${TAB_ID}`,
  });
}

function open(state: EpicCanvasState): void {
  useEpicCanvasStore.setState({
    tabsById: { [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name: "Task" } },
    openTabOrder: [TAB_ID],
    activeTabId: TAB_ID,
    canvasByTabId: { [TAB_ID]: state },
  });
  showSideBySide();
  const session = openStoreForTest({
    epicId: EPIC_ID,
    userId: "user-1",
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  const artifacts = [
    [SPEC_A, "spec"],
    [SPEC_B, "spec"],
    [TICKET_C, "ticket"],
  ] as const;
  session.store.setState({
    snapshotLoaded: true,
    artifacts: {
      allIds: artifacts.map(([tile]) => tile.id),
      byId: Object.fromEntries(
        artifacts.map(([tile, kind]) => [
          tile.id,
          {
            id: tile.id,
            kind,
            title: tile.name,
            folderName: tile.id,
            parentId: null,
            artifactRoomId: null,
            createdAt: 0,
            updatedAt: 0,
            status: kind === "ticket" ? 0 : null,
            createdManually: false,
          },
        ]),
      ),
    },
    artifactRecordMode: WHOLE_LIST_MODE,
    artifactRecordDisplayMode: WHOLE_LIST_MODE,
  });
  onTestFinished(() => session.dispose());
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <TabSurfaceActivityProvider activity={{ visible: true, focused: true }}>
          <EpicSessionContext value={session}>
            <EpicSurface epicId={EPIC_ID} tabId={TAB_ID} />
          </EpicSessionContext>
        </TabSurfaceActivityProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/** The chat's pane and the one drawn for all the others. */
function parts(): readonly [HTMLElement, HTMLElement] {
  const [chat, rest, ...more] = screen.getAllByTestId("tab-group");
  expect(more).toEqual([]);
  return [chat, rest];
}

function avatarIn(part: HTMLElement): HTMLElement {
  return within(part).getByRole("button", { name: "Bot actions for Tracy" });
}

function tabIds(): ReadonlyArray<string | undefined> {
  return screen.queryAllByRole("tab").map((tab) => tab.dataset.tabId);
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useMobileTaskPanelStore.setState({ openTabId: null, openedFrom: null });
});

afterEach(cleanup);

describe("a fixed chat in a task shown side by side", () => {
  it("keeps its pane, with no strip, beside one strip for every other tab", () => {
    open(canvasWithFixedChat());

    const [chat, rest] = parts();
    expect(within(chat).getByTestId(`body-${CHAT.id}`)).toBeTruthy();
    expect(within(chat).queryByTestId("tab-strip")).toBeNull();
    expect(avatarIn(chat)).toBeTruthy();
    expect(within(chat).queryByTestId("tab-strip-task-panel")).toBeNull();
    expect(
      within(rest)
        .getAllByRole("tab")
        .map((tab) => tab.dataset.tabId),
    ).toEqual([SPEC_A.instanceId, SPEC_B.instanceId, TICKET_C.instanceId]);
  });

  it("leaves the tab last looked at in front while the chat is used", () => {
    open(canvasWithFixedChat());
    fireEvent.click(screen.getAllByRole("tab")[2]);
    const front = screen.getByTestId(`body-${TICKET_C.id}`);
    expect(front.dataset.active).toBe("true");

    const body = screen.getByTestId(`body-${CHAT.id}`);
    fireEvent.pointerDown(body, { button: 0 });
    fireEvent.pointerUp(body, { button: 0 });

    expect(canvas().activePaneId).toBe("p-chat");
    expect(body.dataset.active).toBe("true");
    expect(front.dataset.active).toBe("false");
    const [, rest] = parts();
    expect(within(rest).getByTestId(`body-${TICKET_C.id}`)).toBeTruthy();
    expect(screen.getAllByRole("tab")[2].getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(rest.dataset.active).toBe("false");

    fireEvent.pointerDown(within(rest).getByTestId(`body-${TICKET_C.id}`), {
      button: 0,
    });
    expect(canvas().activePaneId).toBe("p-two");
    expect(front.dataset.active).toBe("true");
  });

  it("resizes the two parts and keeps the proportions behind the strip", () => {
    open(canvasWithFixedChat());

    fireEvent.keyDown(screen.getByTestId("split-resize-handle"), {
      key: "ArrowRight",
    });

    const sizes = canvas().sizesByGroupId["g-root"] ?? [];
    expect(sizes.map((size) => Number(size.toFixed(2)))).toEqual([
      0.55, 0.27, 0.18,
    ]);
  });

  it("puts the avatar and the task panel's button over a chat left alone", () => {
    open(canvasWithFixedChat());

    fireEvent.contextMenu(screen.getAllByRole("tab")[0]);
    fireEvent.click(screen.getByText("Close All"));

    const only = screen.getByTestId("tab-group");
    expect(within(only).getByTestId(`body-${CHAT.id}`)).toBeTruthy();
    expect(tabIds()).toEqual([]);
    expect(avatarIn(only)).toBeTruthy();
    fireEvent.click(within(only).getByTestId("tab-strip-task-panel"));
    expect(screen.getByTestId("mobile-task-panel-drawer")).toBeTruthy();
  });

  it("opens a blank tab beside a chat left alone from its bar, not from the avatar", () => {
    open({
      root: { ...pane("p-chat", [CHAT.instanceId]), role: "bots", fixed: true },
      activePaneId: "p-chat",
      tilesByInstanceId: { [CHAT.instanceId]: CHAT },
      sizesByGroupId: {},
    });

    fireEvent.doubleClick(avatarIn(screen.getByTestId("tab-group")));
    expect(collectPanes(canvas().root)).toHaveLength(1);
    fireEvent.doubleClick(screen.getByTestId("fixed-pane-bar"));

    const panes = collectPanes(canvas().root);
    expect(panes.map((each) => each.fixed === true)).toEqual([true, false]);
    expect(panes[0].tabInstanceIds).toEqual([CHAT.instanceId]);
    expect(tabIds()).toEqual(panes[1].tabInstanceIds);
  });

  it("gets its three panes back when the task is shown alone again", () => {
    open(canvasWithFixedChat());

    act(showAlone);

    expect(screen.getAllByTestId("tab-group")).toHaveLength(3);
  });

  it("is not how a canvas without a fixed chat is drawn: that is one pane", () => {
    open({
      ...canvasWithFixedChat(),
      root: group("g-root", "horizontal", [
        pane("p-chat", [CHAT.instanceId]),
        pane("p-one", [SPEC_A.instanceId]),
      ]),
    });

    expect(screen.getByTestId("tab-group").dataset.mergedPane).toBe("true");
  });
});
