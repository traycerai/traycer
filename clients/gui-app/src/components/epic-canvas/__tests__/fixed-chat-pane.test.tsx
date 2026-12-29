/**
 * The assistant task's fixed chat pane on the ordinary desktop view, over the
 * real canvas, store, record list and open paths. Only tile bodies and host
 * reads are faked.
 */
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import "../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import type { HostNotificationEntryV23 } from "@traycer/protocol/host/notifications/contracts";
import { useSyncExternalStore, type ReactNode } from "react";
import {
  defaultParseSearch,
  defaultStringifySearch,
  type RouterHistory,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { artifactProjection } from "@/components/chat/__tests__/agent-reference-chip-support";
import { TileCanvas } from "@/components/epic-canvas/canvas/tile-canvas";
import {
  commitResolvedCanvasDrop,
  resolveCanvasDropPreview,
} from "@/components/epic-canvas/dnd/root-dnd-commits";
import { useEpicRouteSynchronization } from "@/components/epic-canvas/hooks/use-epic-route-synchronization";
import {
  closeBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { TaskAttentionScope } from "@/components/task-bots/task-panel/task-attention-scope";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { openInBotsPaneOnLeft } from "@/lib/bots-in-tasks/open-task-pane";
import { tileIntent, type TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import {
  dispatchAction,
  type KeybindingRouter,
} from "@/lib/keybindings/dispatch";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { epicCanvasKey } from "@/lib/persist";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  group,
  pane,
  SPEC_A,
  SPEC_B,
  TEST_HOST_ID,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import {
  collectPanes,
  type TileLayoutNode,
  type TilePane,
} from "@/stores/epics/canvas/tile-tree";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import {
  listedChatRecord,
  type LaneServedSession,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  clearOpeningSends,
  recordOpeningSend,
} from "@/stores/sandboxes/opening-send-store";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import { createPersistentMemoryHistory } from "@/lib/persistent-history";
import { epicPathname } from "@/lib/routes";
import {
  normalizeEpicFocusSearch,
  type EpicFocusSearch,
} from "@/routes/epic-route-search";

const USER_ID = "user-1";
const ASSISTANT_ID = assistantTaskIdFor(USER_ID);
const ORDINARY_ID = "epic-ordinary";
const TAB_ID = "tab-fixed";

function chatTile(id: string, name: string): EpicCanvasTileRef {
  return {
    type: "chat",
    id,
    instanceId: `${id}-tile`,
    name,
    hostId: TEST_HOST_ID,
    ownerUserId: USER_ID,
  };
}

const BOT = chatTile("bot-1", "Tracy");
const OLD_BOT = chatTile("bot-0", "Old Tracy");
const WORKER = chatTile("worker-1", "Worker");
const SIDE = chatTile("side-1", "Aside");
const THREAD = chatTile("thread-1", "Follow-up");

const opens = vi.hoisted(() => ({
  next: null as TileOpenIntent | null,
}));

/** The installed app's history, in the phone cases only. */
const page = vi.hoisted(() => ({ history: null as RouterHistory | null }));

const openSkills = vi.hoisted(() => vi.fn());

vi.mock("@/hooks/skill-store/use-open-bot-skills", () => ({
  useOpenBotSkills: () => ({ open: openSkills }),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useMatch: () => undefined,
  useNavigate: () => commitSearch,
  useRouter: () => ({
    history: page.history ?? {},
    navigate: commitSearch,
    get state() {
      const pathname = page.history?.location.pathname ?? "/";
      return { location: { pathname, search: readAddress() } };
    },
  }),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

vi.mock("@/components/epic-canvas/hooks/use-canvas-host-id", () => ({
  useCanvasHostId: () => "host-test",
}));

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatList: () => ({
    data: { chats: [] },
    isEnabled: true,
    isSuccess: true,
    isError: false,
    isPending: false,
    isFetching: false,
    error: null,
  }),
  useCloudChatHasCloudAuthorization: () => true,
}));

vi.mock("@/hooks/environment/use-environment-arms", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/environment/use-environment-arms")
  >()),
  useEnvironmentArmChatState: () => ({ chats: [], settled: true }),
}));

vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicArtifact: (id: string) => ({ id }),
  useEpicSnapshotLoaded: () => true,
  useEpicShown: () => true,
}));

vi.mock(
  "@/components/epic-canvas/snapshots/snapshot-loading-context-value",
  () => ({
    useSnapshotLoading: () => ({
      snapshotLoaded: true,
      snapshotFetchError: null,
    }),
    useSnapshotShown: () => true,
  }),
);

// Reads the task's sandbox through a host runtime this harness doesn't mount.
vi.mock("@/components/sandboxes/rested-task-message-line", () => ({
  RestedTaskMessageLine: () => null,
}));

// A drag is under way, so every pane that takes a drop draws its drop zone.
vi.mock("@/components/epic-canvas/dnd/dnd-store", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/epic-canvas/dnd/dnd-store")
  >()),
  useEpicDndCanvasDragActive: () => true,
}));

vi.mock("@/components/epic-canvas/renderers/epic-node-tile", () => ({
  EpicNodeTile: (props: { readonly node: EpicCanvasTileRef }) => (
    <FakeBody tile={props.node} />
  ),
}));

// A blank tab's body: the opener, which needs the command palette's providers.
vi.mock("@/components/epic-canvas/canvas/pane-opener", () => ({
  PaneOpener: () => null,
}));

// Chats are drawn by the hosted surface, which this slot stands in for.
vi.mock("@/components/epic-canvas/surface-host/tile-surface-slot", () => ({
  TileSurfaceSlot: (props: { readonly node: EpicCanvasTileRef }) => (
    <FakeBody tile={props.node} />
  ),
}));

function FakeBody(props: { readonly tile: EpicCanvasTileRef }): ReactNode {
  const { openTile } = useEpicTileNavigation();
  return (
    <div data-testid={`body-${props.tile.id}`}>
      <button
        type="button"
        onClick={() => {
          if (opens.next !== null) openTile(opens.next, "user");
        }}
      >
        Open next
      </button>
    </div>
  );
}

const ROUTER: KeybindingRouter = {
  getPathname: () =>
    `/epics/${useEpicCanvasStore.getState().tabsById[TAB_ID]?.epicId}/${TAB_ID}`,
  navigateHome: () => undefined,
  navigateSettings: () => undefined,
  navigateSettingsSection: () => undefined,
  navigateToEpic: () => undefined,
  navigateToEpicList: () => undefined,
  navigateToEpicTab: () => undefined,
  navigateToTabIntent: () => undefined,
  isHistoryNavAvailable: () => false,
  canGoBack: () => false,
  canGoForward: () => false,
  goBack: () => undefined,
  goForward: () => undefined,
};

let session: LaneServedSession | null = null;

interface Listed {
  readonly tile: EpicCanvasTileRef;
  readonly parentId: string | null;
  readonly archived: boolean;
}

const BOT_ROW: Listed = { tile: BOT, parentId: null, archived: false };
const WORKER_ROW: Listed = { tile: WORKER, parentId: BOT.id, archived: false };
const BOT_AND_WORKER: ReadonlyArray<Listed> = [BOT_ROW, WORKER_ROW];

function recordOf(row: Listed): CompatibleChatRecordSummary {
  return {
    ...listedChatRecord({
      chatId: row.tile.id,
      ownerUserId: USER_ID,
      originHostId: TEST_HOST_ID,
      title: row.tile.name,
      parentChatId: row.parentId,
      docResident: false,
    }),
    revision: row.archived ? 2 : 1,
    archived: row.archived,
    archivedAt: row.archived ? 1 : null,
  };
}

/** The task's chat records arrive, as one `listChatRecords` answer. */
function applyRecords(
  records: ReadonlyArray<CompatibleChatRecordSummary>,
): void {
  const opened = session;
  if (opened === null) throw new Error("expected a session");
  act(() => {
    const state = opened.handle.store.getState();
    state.applyChatRecords(records, null);
    state.markChatRecordListAuthoritative();
  });
}

function recordsArrive(rows: ReadonlyArray<Listed>): void {
  applyRecords(rows.map(recordOf));
}

function avatarButton(): HTMLElement {
  return screen.getByRole("button", { name: "Bot actions for Tracy" });
}

function canvas(): EpicCanvasState {
  const current = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
  if (current === undefined) throw new Error("expected a canvas");
  return current;
}

/** Each pane's chat or artifact ids, left to right. */
function layout(): ReadonlyArray<ReadonlyArray<string | undefined>> {
  const current = canvas();
  return collectPanes(current.root).map((each) =>
    each.tabInstanceIds.map((id) => current.tilesByInstanceId[id]?.id),
  );
}

function rootSizes(): ReadonlyArray<number> | undefined {
  const { root, sizesByGroupId } = canvas();
  return root === null ? undefined : sizesByGroupId[root.id];
}

function fixedPaneId(): string {
  const found = collectPanes(canvas().root).find((each) => each.fixed === true);
  if (found === undefined) throw new Error("expected a fixed pane");
  return found.id;
}

function paneOf(id: string): HTMLElement {
  const found = screen.getByTestId(`body-${id}`).closest("[data-group-id]");
  if (!(found instanceof HTMLElement)) throw new Error("expected a pane");
  return found;
}

function readAddress(): EpicFocusSearch {
  return normalizeEpicFocusSearch(
    defaultParseSearch(page.history?.location.search ?? ""),
  );
}

function commitSearch(options: {
  readonly search: (previous: EpicFocusSearch) => EpicFocusSearch;
  readonly replace: boolean;
}): Promise<void> {
  if (page.history === null) return Promise.resolve();
  const search = defaultStringifySearch(options.search(readAddress()));
  const href = `${page.history.location.pathname}${search}`;
  if (options.replace) page.history.replace(href);
  else page.history.push(href);
  return Promise.resolve();
}

function subscribeToAddress(onChange: () => void): () => void {
  return page.history?.subscribe(onChange) ?? (() => undefined);
}

function Sync(props: { readonly epicId: string }): null {
  useSyncExternalStore(subscribeToAddress, () => page.history?.location.search);
  useEpicRouteSynchronization({
    epicId: props.epicId,
    tabId: TAB_ID,
    ...readAddress(),
  });
  return null;
}

/** Mounts the task's canvas and route sync, before any record has arrived. */
function mount(epicId: string): void {
  mountWithin(epicId, (canvasView) => canvasView);
}

function mountWithin(
  epicId: string,
  scope: (canvasView: ReactNode) => ReactNode,
): void {
  const opened = newEmptyEpicSessionForUser(epicId, TEST_HOST_ID, USER_ID);
  session = opened;
  // The open sweep closes a tile whose artifact the task doesn't hold.
  opened.handle.store.setState({
    artifactRecordMode: WHOLE_LIST_MODE,
    artifactRecordDisplayMode: WHOLE_LIST_MODE,
    artifacts: {
      allIds: [SPEC_A.id, SPEC_B.id],
      byId: {
        [SPEC_A.id]: artifactProjection(SPEC_A.id),
        [SPEC_B.id]: artifactProjection(SPEC_B.id),
      },
    },
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <EpicSessionContext value={opened.handle}>
          <Sync epicId={epicId} />
          {scope(<TileCanvas epicId={epicId} tabId={TAB_ID} />)}
        </EpicSessionContext>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function openTab(epicId: string): void {
  useEpicCanvasStore.getState().openEpicTabWithId(TAB_ID, epicId, "Task");
}

/** A layout as an earlier window left it, before the task is opened. */
function seed(epicId: string, saved: EpicCanvasState): void {
  openTab(epicId);
  useEpicCanvasStore.setState({ canvasByTabId: { [TAB_ID]: saved } });
}

/** A task opened for the first time, with her chat fixed. */
function openAssistant(): void {
  openTab(ASSISTANT_ID);
  mount(ASSISTANT_ID);
  recordsArrive(BOT_AND_WORKER);
}

/** Presses a control in her chat that opens `intent`. */
async function openFromChat(intent: TileOpenIntent): Promise<void> {
  opens.next = intent;
  await userEvent.click(
    within(screen.getByTestId(`body-${BOT.id}`)).getByRole("button", {
      name: "Open next",
    }),
  );
}

function artifactIntent(node: EpicCanvasTileRef): TileOpenIntent {
  return tileIntent(node, { tabId: TAB_ID }, "explicit", "direct_ui");
}

function dispatch(action: Parameters<typeof dispatchAction>[0]): void {
  act(() => {
    dispatchAction(action, ROUTER);
  });
}

/** A saved layout; `tiles` are the ones its panes name. */
function saved(
  root: TileLayoutNode,
  activePaneId: string,
  tiles: ReadonlyArray<EpicCanvasTileRef>,
): EpicCanvasState {
  return {
    root,
    activePaneId,
    tilesByInstanceId: Object.fromEntries(
      tiles.map((tile) => [tile.instanceId, tile]),
    ),
    sizesByGroupId: root.kind === "group" ? { [root.id]: [0.6, 0.4] } : {},
  };
}

function fixedPane(instanceIds: ReadonlyArray<string>): TilePane {
  return { ...pane("p-chat", instanceIds), role: "bots", fixed: true };
}

/** An earlier build's layout: no pane has a role or is fixed. */
function earlierLayout(): EpicCanvasState {
  return saved(
    group("g-root", "horizontal", [
      pane("p-main", [BOT.instanceId, SPEC_A.instanceId]),
      pane("p-side", [WORKER.instanceId]),
    ]),
    "p-side",
    [BOT, SPEC_A, WORKER],
  );
}

/** Saves `saved` to local storage and reads it back through the persist parser. */
async function restart(): Promise<void> {
  const blob = window.localStorage.getItem(epicCanvasKey(null));
  if (blob === null) throw new Error("expected a saved layout");
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  window.localStorage.setItem(epicCanvasKey(null), blob);
  await useEpicCanvasStore.persist.rehydrate();
}

beforeEach(() => {
  opens.next = null;
  window.localStorage.clear();
  useEpicCanvasStore.persist.setOptions({ name: epicCanvasKey(null) });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  // The keyboard dispatch acts on the tab the header has in front.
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
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER_ID, userName: "Person", email: "person@example.test" },
      { userId: USER_ID, username: "Person" },
      [],
    );
});

afterEach(() => {
  cleanup();
  clearOpeningSends();
  __getOpenEpicRegistryForTests().disposeAll();
  session?.handle.dispose();
  session = null;
  useAuthStore.getState().setSignedOut();
  closeBotSettings();
  openSkills.mockClear();
  __resetHostNotificationsStoreForTests();
  page.history = null;
  setPhoneLayoutOnly(false);
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
});

describe("the assistant task's fixed chat pane", () => {
  it("fills the canvas with no tab strip, shares it half and half, and takes it back", async () => {
    openAssistant();
    const chat = screen.getByTestId(`body-${BOT.id}`);
    expect(layout()).toEqual([[BOT.id]]);
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByTestId("tab-strip")).toBeNull();
    expect(within(paneOf(BOT.id)).getByTestId("fixed-pane-bar")).toBeTruthy();
    expect(
      within(paneOf(BOT.id)).getByRole("button", { name: /^Bot actions/ }),
    ).toBeTruthy();

    await openFromChat(artifactIntent(SPEC_A));
    expect(layout()).toEqual([[BOT.id], [SPEC_A.id]]);
    expect(rootSizes()).toEqual([0.5, 0.5]);
    expect(screen.getByTestId(`body-${BOT.id}`)).toBe(chat);
    expect(within(paneOf(BOT.id)).queryByRole("tab")).toBeNull();
    expect(within(paneOf(SPEC_A.id)).getAllByRole("tab")).toHaveLength(1);
    expect(screen.getAllByTestId("fixed-pane-bar")).toHaveLength(1);
    expect(paneOf(BOT.id).contains(avatarButton())).toBe(true);

    await openFromChat(artifactIntent(SPEC_B));
    expect(layout()).toEqual([[BOT.id], [SPEC_A.id, SPEC_B.id]]);

    dispatch("tab.close");
    dispatch("tab.close");
    expect(layout()).toEqual([[BOT.id]]);
    expect(screen.getByTestId(`body-${BOT.id}`)).toBe(chat);
    expect(screen.queryByTestId("split-resize-handle")).toBeNull();
  });

  it.each([
    "tab.close",
    "tab.close-all",
    "group.split.horizontal",
    "group.split.vertical",
    "group.split-right",
  ] as const)("leaves the canvas as it was on %s", async (action) => {
    openAssistant();
    await openFromChat(artifactIntent(SPEC_A));
    await userEvent.click(screen.getByTestId(`body-${BOT.id}`));
    expect(canvas().activePaneId).toBe(fixedPaneId());
    const before = canvas();

    dispatch(action);

    expect(canvas()).toBe(before);
  });

  it("takes a drop nowhere and cannot be dragged out", async () => {
    openAssistant();
    await openFromChat(artifactIntent(SPEC_A));
    const zones = (id: string) =>
      within(paneOf(id)).queryAllByTestId("pane-drop-zone");
    expect(zones(SPEC_A.id)).toHaveLength(1);
    expect(zones(BOT.id)).toHaveLength(0);
    const before = canvas();
    const [chat, side] = collectPanes(before.root);

    for (const x of [200, 390]) {
      drop(tabDrag(chat.id, chat.tabInstanceIds[0]), bodyOf(side.id), x);
    }

    expect(canvas().root).toBe(before.root);
  });

  it.each<[string, number]>([
    ["in its middle", 200],
    ["on its left edge", 10],
    ["on its right edge", 390],
  ])("lands a task panel row dropped %s to the right of her chat", (_at, x) => {
    openAssistant();
    const controller = getEpicSessionController();
    const tab = controller.readTabSnapshot(ASSISTANT_ID, TAB_ID);
    const handle = session?.handle;
    if (handle === undefined) throw new Error("expected the assistant task");
    const publishedTab = vi
      .spyOn(controller, "readTabSnapshot")
      .mockReturnValue({ ...tab, handle });

    try {
      drop(
        {
          kind: "sidebar-node",
          epicId: ASSISTANT_ID,
          viewTabId: TAB_ID,
          hostId: TEST_HOST_ID,
          nodeId: SPEC_B.id,
          ownerUserId: null,
          chatRow: false,
          mentionOnly: false,
          rowKind: null,
          title: null,
        },
        bodyOf(fixedPaneId()),
        x,
      );
    } finally {
      publishedTab.mockRestore();
    }

    expect(layout()).toEqual([[BOT.id], [SPEC_B.id]]);
  });

  it.each<[string, (paneId: string) => DropTarget]>([
    ["middle", bodyOf],
    ["tab strip", stripOf],
  ])(
    "takes no open tab dropped on the %s of her pane",
    async (_where, targetOf) => {
      openAssistant();
      await openFromChat(artifactIntent(SPEC_A));
      const [, side] = collectPanes(canvas().root);
      const before = canvas();

      drop(
        tabDrag(side.id, side.tabInstanceIds[0]),
        targetOf(fixedPaneId()),
        200,
      );

      expect(canvas().root).toBe(before.root);
    },
  );

  it.each([
    ["left", 10],
    ["right", 390],
  ])(
    "puts an open tab dropped on her chat's %s edge to its right",
    async (_edge, x) => {
      openAssistant();
      await openFromChat(artifactIntent(SPEC_A));
      await openFromChat(artifactIntent(SPEC_B));
      const [, side] = collectPanes(canvas().root);

      drop(tabDrag(side.id, side.tabInstanceIds[1]), bodyOf(fixedPaneId()), x);

      expect(layout()).toEqual([[BOT.id], [SPEC_A.id], [SPEC_B.id]]);
    },
  );

  it.each<[string, string, () => Promise<void> | void]>([
    [
      "a preview click",
      SPEC_A.id,
      () => openFromChat({ ...artifactIntent(SPEC_A), gesture: "single" }),
    ],
    [
      "a middle-click",
      SPEC_A.id,
      () =>
        openFromChat({
          ...artifactIntent(SPEC_A),
          gesture: "single",
          modifiers: { shift: false, alt: false, middle: true },
        }),
    ],
    [
      "a host push",
      SPEC_A.id,
      () => openFromChat({ ...artifactIntent(SPEC_A), gesture: "host" }),
    ],
    [
      "a side chat",
      SIDE.id,
      () =>
        openFromChat({
          ...artifactIntent(SIDE),
          placement: {
            kind: "beside",
            paneId: fixedPaneId(),
            category: "side-chat",
          },
        }),
    ],
    [
      "a tile history restores while her chat is active",
      SIDE.id,
      () =>
        act(() => {
          useEpicCanvasStore
            .getState()
            .restoreClosedTilePreview(TAB_ID, null, SIDE);
        }),
    ],
    [
      "a bot opened in the bots pane",
      SIDE.id,
      () => act(() => openInBotsPaneOnLeft(ASSISTANT_ID, SIDE)),
    ],
  ])("puts %s beside her chat", async (_name, landed, open) => {
    openAssistant();

    await open();

    expect(layout()).toEqual([[BOT.id], [landed]]);
  });

  it("groups a middle-clicked chat with another chat's pane, not with hers", async () => {
    const root = group("g-root", "horizontal", [
      fixedPane([BOT.instanceId]),
      pane("p-spec", [SPEC_A.instanceId]),
      pane("p-worker", [WORKER.instanceId]),
    ]);
    seed(ASSISTANT_ID, saved(root, "p-chat", [BOT, SPEC_A, WORKER]));
    mount(ASSISTANT_ID);
    recordsArrive(BOT_AND_WORKER);

    await openFromChat({
      ...artifactIntent(SIDE),
      gesture: "single",
      modifiers: { shift: false, alt: false, middle: true },
    });

    expect(layout()).toEqual([[BOT.id], [SPEC_A.id], [WORKER.id, SIDE.id]]);
  });

  it("puts a new blank tab beside her chat", () => {
    openAssistant();

    dispatch("tab.new");

    expect(layout()).toHaveLength(2);
    expect(layout()[0]).toEqual([BOT.id]);
    expect(rootSizes()).toEqual([0.5, 0.5]);
  });

  it("leaves no empty pane when the phone lets go of the last tile beside her chat", async () => {
    openAssistant();
    await openFromChat(artifactIntent(SPEC_A));
    await userEvent.click(screen.getByTestId(`body-${BOT.id}`));
    const [, side] = collectPanes(canvas().root);
    const hold = useEpicCanvasStore.getState().setMobileSecondaryTile;

    act(() => {
      hold(TAB_ID, { instanceId: side.tabInstanceIds[0], transient: true });
      hold(TAB_ID, null);
    });

    expect(layout()).toEqual([[BOT.id]]);
  });

  it("makes no second tab of the task from the keyboard", () => {
    openAssistant();

    dispatch("epic.duplicate-tab");

    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([TAB_ID]);
  });
});

describe("the fixed pane as the task's records arrive", () => {
  it("draws no chat until they name the bot, and never a worker's as hers", () => {
    seed(
      ASSISTANT_ID,
      saved(pane("p-main", [WORKER.instanceId]), "p-main", [WORKER]),
    );
    mount(ASSISTANT_ID);
    expect(screen.queryByTestId(/^body-/)).toBeNull();

    recordsArrive([WORKER_ROW]);
    expect(screen.queryByTestId(/^body-/)).toBeNull();

    recordsArrive(BOT_AND_WORKER);
    expect(layout()).toEqual([[BOT.id], [WORKER.id]]);
    expect(fixedPaneId()).toBe(collectPanes(canvas().root)[0].id);
  });

  it("draws a chat this window just sent while the records don't name the bot", () => {
    const opening: EpicCanvasTileRef = {
      type: "chat-opening",
      id: "opening-chat",
      instanceId: "opening-tile",
      name: "New chat",
      hostId: TEST_HOST_ID,
    };
    const root = pane("p-opening", [opening.instanceId]);
    seed(ASSISTANT_ID, saved(root, "p-opening", [opening]));
    recordOpeningSend({
      sendId: "send-opening",
      epicId: ASSISTANT_ID,
      instanceId: "opening-tile",
      content: MESSAGE_CONTENT,
      settings: PICKED_SETTINGS,
      createdAt: 1_000,
      typed: null,
      selection: null,
    });

    mount(ASSISTANT_ID);

    expect(screen.getByTestId("tab-group")).toBeTruthy();
    expect(screen.queryByTestId("canvas-skeleton")).toBeNull();
  });

  it("swaps the published copy in her pane for the live chat, and closes that chat's tab beside it", () => {
    const copy = makePublishedChatTileRef({
      taskId: ASSISTANT_ID,
      chatId: BOT.id,
      ownerUserId: USER_ID,
      ownerHostId: TEST_HOST_ID,
      name: BOT.name,
      hostId: TEST_HOST_ID,
    });
    const root = group("g-root", "horizontal", [
      fixedPane([copy.instanceId]),
      pane("p-side", [BOT.instanceId, SPEC_A.instanceId]),
    ]);
    seed(ASSISTANT_ID, saved(root, "p-side", [copy, BOT, SPEC_A]));
    mount(ASSISTANT_ID);

    expect(layout()).toEqual([[BOT.id], [SPEC_A.id]]);
  });

  it("waits for the whole record list before taking a chat for the bot", () => {
    openTab(ASSISTANT_ID);
    mount(ASSISTANT_ID);

    act(() => {
      session?.handle.store.getState().applyChatRecords(
        [
          listedChatRecord({
            chatId: OLD_BOT.id,
            ownerUserId: USER_ID,
            originHostId: TEST_HOST_ID,
            title: OLD_BOT.name,
            parentChatId: null,
            docResident: false,
          }),
        ],
        null,
      );
    });

    expect(screen.queryByTestId(/^body-/)).toBeNull();
    expect(layout().flat()).toEqual([]);
  });

  it("replaces an archived bot's chat in the fixed pane with the current bot's", () => {
    openTab(ASSISTANT_ID);
    mount(ASSISTANT_ID);
    const old: Listed = { tile: OLD_BOT, parentId: null, archived: false };
    recordsArrive([old]);
    expect(layout()).toEqual([[OLD_BOT.id]]);

    recordsArrive([{ ...old, archived: true }, BOT_ROW]);

    expect(layout()).toEqual([[BOT.id]]);
    expect(screen.getByTestId(`body-${BOT.id}`)).toBeTruthy();
    expect(screen.queryByTestId(`body-${OLD_BOT.id}`)).toBeNull();
  });

  it("fixes her chat at the left of an earlier build's layout and keeps the rest", async () => {
    seed(ASSISTANT_ID, earlierLayout());
    await restart();
    mount(ASSISTANT_ID);
    recordsArrive(BOT_AND_WORKER);

    expect(layout()).toEqual([[BOT.id], [SPEC_A.id], [WORKER.id]]);
    expect(fixedPaneId()).toBe(collectPanes(canvas().root)[0].id);
    expect(rootSizes()).toEqual([0.5, 0.3, 0.2]);
    expect(canvas().activePaneId).toBe("p-side");
  });

  it("comes back from a restart with its fixed pane", async () => {
    openAssistant();
    await openFromChat(artifactIntent(SPEC_A));
    const id = fixedPaneId();
    cleanup();

    await restart();

    expect(fixedPaneId()).toBe(id);
    expect(layout()).toEqual([[BOT.id], [SPEC_A.id]]);
  });

  it.each([
    ["holds a worker's chat", [WORKER.instanceId]],
    ["holds two tiles", [SPEC_B.instanceId, SPEC_A.instanceId]],
  ])(
    "gives her chat a pane to itself when the saved fixed pane %s",
    async (_how, held) => {
      const tiles = [WORKER, SPEC_A, SPEC_B];
      seed(ASSISTANT_ID, saved(fixedPane(held), "p-chat", tiles));
      await restart();
      mount(ASSISTANT_ID);
      recordsArrive(BOT_AND_WORKER);

      expect(layout()[0]).toEqual([BOT.id]);
    },
  );

  it("puts her chat back in a fresh fixed pane when its tile is retired", async () => {
    openAssistant();
    await openFromChat(artifactIntent(SPEC_A));
    const [retired] = collectPanes(canvas().root)[0].tabInstanceIds;

    act(() => {
      useEpicCanvasStore
        .getState()
        .retireRefusedChatTiles(ASSISTANT_ID, new Set([retired]), TAB_ID);
    });

    expect(layout()).toEqual([[BOT.id], [SPEC_A.id]]);
    const [chat] = collectPanes(canvas().root);
    expect(chat.id).toBe(fixedPaneId());
    expect(chat.tabInstanceIds[0]).not.toBe(retired);
    expect(screen.getByTestId(`body-${BOT.id}`)).toBeTruthy();
  });

  it("draws the saved layout while reading its chats has failed, and fixes hers once read", () => {
    seed(ASSISTANT_ID, earlierLayout());
    mount(ASSISTANT_ID);
    expect(screen.queryByTestId(/^body-/)).toBeNull();

    act(() => session?.handle.store.getState().setChatRecordListFailed(true));

    expect(screen.getByTestId(`body-${BOT.id}`)).toBeTruthy();
    expect(screen.getByTestId(`body-${WORKER.id}`)).toBeTruthy();
    expect(layout()).toEqual([[BOT.id, SPEC_A.id], [WORKER.id]]);
    expect(collectPanes(canvas().root).some((each) => each.fixed)).toBe(false);

    act(() => session?.handle.store.getState().setChatRecordListFailed(false));
    recordsArrive(BOT_AND_WORKER);
    expect(layout()).toEqual([[BOT.id], [SPEC_A.id], [WORKER.id]]);
    expect(fixedPaneId()).toBe(collectPanes(canvas().root)[0].id);
  });

  it("gives an ordinary task no fixed pane, a closable chat tab and a duplicate", async () => {
    seed(ORDINARY_ID, earlierLayout());
    mount(ORDINARY_ID);
    recordsArrive(BOT_AND_WORKER);

    expect(collectPanes(canvas().root).map((each) => each.id)).toEqual([
      "p-main",
      "p-side",
    ]);
    expect(screen.queryByTestId("fixed-pane-bar")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Bot actions/ })).toBeNull();

    await userEvent.click(
      within(paneOf(BOT.id)).getByRole("button", { name: /Close Tracy/ }),
    );
    expect(layout().flat()).toEqual([SPEC_A.id, WORKER.id]);

    dispatch("epic.duplicate-tab");
    expect(useEpicCanvasStore.getState().openTabOrder).toHaveLength(2);
  });
});

describe("the bot's avatar over her chat", () => {
  it("opens Edit bot and Skills by pointer and by keyboard", async () => {
    openAssistant();
    const button = avatarButton();
    const entries = () =>
      screen.getAllByRole("menuitem").map((item) => item.textContent);

    await userEvent.click(button);
    expect(entries()).toEqual(["Edit bot", "Skills"]);
    await userEvent.click(screen.getByRole("menuitem", { name: "Edit bot" }));
    const target = useBotSettingsDialogStore.getState().target;
    expect(target).toMatchObject({
      taskId: ASSISTANT_ID,
      botChatId: BOT.id,
      view: "settings",
    });
    expect(target?.opener).toBe(button);
    expect(document.activeElement).toBe(button);
    const asked = {
      taskId: ASSISTANT_ID,
      chatId: BOT.id,
      hostId: TEST_HOST_ID,
    };
    await userEvent.click(button);
    await userEvent.click(screen.getByRole("menuitem", { name: "Skills" }));
    expect(openSkills).toHaveBeenLastCalledWith(asked);
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(openSkills.mock.calls).toEqual([[asked], [asked]]);
    await userEvent.keyboard("{Enter}");
    expect(entries()).toEqual(["Edit bot", "Skills"]);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("follows a change of the bot's look without being drawn anew", () => {
    openAssistant();
    const button = avatarButton();
    const before = button.innerHTML;
    applyRecords([
      {
        ...recordOf(BOT_ROW),
        revision: 2,
        appearance: { mark: null, color: "#4a6fe3" },
      },
      recordOf(WORKER_ROW),
    ]);
    expect(avatarButton()).toBe(button);
    expect(button.innerHTML).not.toBe(before);
  });
});

describe("a thread of her bot", () => {
  it.each<[string, string, boolean, string]>([
    ["leaving her task's panel closed", ASSISTANT_ID, true, "artifacts"],
    ["showing an ordinary task's Bots", ORDINARY_ID, false, "bots"],
  ])(
    "opens from the needs-you key, %s",
    (_name, epicId, collapsed, panelId) => {
      openTab(epicId);
      mountWithin(epicId, (canvasView) => (
        <TaskAttentionScope epicId={epicId} tabId={TAB_ID}>
          {canvasView}
        </TaskAttentionScope>
      ));
      applyRecords([
        recordOf(BOT_ROW),
        {
          ...recordOf({ tile: THREAD, parentId: null, archived: false }),
          chatKind: "thread",
          threadOf: BOT.id,
        },
      ]);
      act(() => {
        useLeftPanelStore.getState().setActivePanelId(TAB_ID, "artifacts");
        useLeftPanelStore.getState().setMainCollapsed(TAB_ID, true);
        useHostNotificationsStore.getState().applySnapshot({
          attention: { entries: [], nextCursor: null },
          recent: { entries: [approvalOf(epicId)], nextCursor: null },
          summary: { unreadCount: 1, attentionCount: 0 },
        });
      });

      dispatch("attention.needsYou");
      const panel = useLeftPanelStore.getState();
      expect(panel.isMainCollapsed(TAB_ID)).toBe(collapsed);
      expect(panel.getActivePanelId(TAB_ID)).toBe(panelId);
      fireEvent.contextMenu(screen.getByRole("tab", { name: /Follow-up/ }));
      expect(screen.getByRole("menuitem", { name: "Close All" })).toBeTruthy();
      expect(
        screen.queryAllByRole("menuitem", { name: "Reveal in Sidebar" }),
      ).toHaveLength(collapsed ? 0 : 1);
    },
  );
});

function approvalOf(epicId: string): HostNotificationEntryV23 {
  return {
    id: "approval-thread",
    updatedAt: 10,
    readAt: null,
    kind: "approval.requested",
    sourceRef: "approval-thread",
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    epicId,
    chatId: THREAD.id,
    payload: {
      kind: "approval",
      epicId,
      chatId: THREAD.id,
      chatTitle: THREAD.name,
      taskTitle: "Task",
      approvalId: "approval-thread",
    },
  };
}

type Drop = Parameters<typeof resolveCanvasDropPreview>[0];
type DropTarget = Drop["target"];

function tabDrag(sourceGroupId: string, instanceId: string): Drop["source"] {
  return {
    kind: "artifact-tab",
    epicId: ASSISTANT_ID,
    viewTabId: TAB_ID,
    sourceGroupId,
    tabId: instanceId,
    isPreview: false,
  };
}

function bodyOf(paneId: string): DropTarget {
  return {
    kind: "artifact-tab-group-body",
    viewTabId: TAB_ID,
    groupId: paneId,
    tabCount: 1,
  };
}

function stripOf(paneId: string): DropTarget {
  return {
    kind: "artifact-tab-strip-end",
    viewTabId: TAB_ID,
    groupId: paneId,
    index: 1,
  };
}

/** Releases a drag on `target`, `x` pixels into a 400 px wide one. */
function drop(source: Drop["source"], target: DropTarget, x: number): void {
  const preview = resolveCanvasDropPreview({
    source,
    target,
    activeRect: null,
    targetRect: { left: 0, top: 0, width: 400, height: 400 },
    targetElement: null,
    point: { x, y: 200 },
  });
  act(() => {
    commitResolvedCanvasDrop(
      { source, target, preview },
      (_epicId, _tabId, prepare) => prepare(),
    );
  });
}

/** The installed phone app, on her task with this in the address. */
function openPhone(search: Record<string, unknown>): void {
  setPhoneLayoutOnly(true);
  page.history = createPersistentMemoryHistory(
    `${epicPathname({ epicId: ASSISTANT_ID, tabId: TAB_ID })}${defaultStringifySearch(search)}`,
    null,
  );
}

function shownBodies(): ReadonlyArray<string | null> {
  return screen
    .queryAllByTestId(/^body-/)
    .map((body) => body.getAttribute("data-testid"));
}

describe("her task on the phone, with a worker's chat last in front", () => {
  const fixedLayout = saved(
    group("g-root", "horizontal", [
      fixedPane([BOT.instanceId]),
      pane("p-side", [WORKER.instanceId]),
    ]),
    "p-side",
    [BOT, WORKER],
  );
  const workerTile = {
    focusPaneId: "p-side",
    focusTileInstanceId: WORKER.instanceId,
  };
  const workerNotice = { focusArtifactId: WORKER.id, focusedAt: 1_000 };

  it.each([
    ["hers on a plain open of an earlier layout", earlierLayout(), {}, BOT],
    ["hers on a plain open of a fixed layout", fixedLayout, {}, BOT],
    ["the worker's on its tile's address", earlierLayout(), workerTile, WORKER],
    ["the worker's on its notification", earlierLayout(), workerNotice, WORKER],
  ])("shows %s", (_open, layoutSaved, search, shown) => {
    openPhone(search);
    seed(ASSISTANT_ID, layoutSaved);
    mount(ASSISTANT_ID);
    recordsArrive(BOT_AND_WORKER);

    expect(shownBodies()).toEqual([`body-${shown.id}`]);
  });

  it("stays on the worker's chat opened from hers", async () => {
    openPhone({});
    openAssistant();

    await openFromChat(artifactIntent(WORKER));

    expect(shownBodies()).toEqual([`body-${WORKER.id}`]);
  });
});
