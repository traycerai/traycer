import "../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterContextProvider,
  type RouterHistory,
} from "@tanstack/react-router";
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
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { SandboxFrameProps } from "@/components/sandbox/sandbox-frame";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import { renderHostedChatSurfaceBody } from "@/components/epic-canvas/surface-host/hosted-chat-surface-body";
import { resetTileSurfaceMembershipForTesting } from "@/components/epic-canvas/surface-host/tile-surface-membership";
import { resetTileSurfaceEnvironmentRegistryForTesting } from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import { resetTileSurfaceGeometryCoordinatorForTesting } from "@/components/epic-canvas/surface-host/tile-surface-geometry-coordinator";
import { MobileEpicTileView } from "@/components/epic-canvas/mobile/mobile-epic-tile-view";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { useSystemBack } from "@/components/layout/shell/use-system-back";
import { FakeSystemBack } from "@/components/layout/shell/__tests__/fake-system-back";
import { TooltipProvider } from "@/components/ui/tooltip";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import { createAppQueryClient } from "@/lib/query-client";
import { setMobileApp } from "@/lib/mobile-app";
import { parseNestedFocusTargetFromHref } from "@/lib/epic-nested-focus-route";
import { createPersistentMemoryHistory } from "@/lib/persistent-history";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type {
  EpicCanvasTileRef,
  EpicNodeRef,
} from "@/stores/epics/canvas/types";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { useTabsStore } from "@/stores/tabs/store";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import {
  installShellForm,
  SHELL_WIDTH_MENU,
  type ShellFormHarness,
} from "../../../../__tests__/mobile-level2-form-harness";

// Back on an HTML artifact tile on the phone: steps back a page while off the
// entry page, and otherwise runs the same history `goBack` the phone's system
// back runs. Uses the real phone view, tile bar, artifact controls, open path,
// system-back hook and app history; only the sandboxed page and chat transcript
// are stood in for.

const EPIC_ID = "epic-1";
const VIEW_TAB_ID = "view-tab-1";
const PANE_ID = "pane-A";
const HOST_ID = "host-A";
const CHAT_SCROLL_TOP = 240;

const mocks = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
}));
const frames = vi.hoisted(() => ({
  byTitle: new Map<string, SandboxFrameProps>(),
}));
/** What the chat stand-in's "Open" opens. */
const pendingOpen = vi.hoisted(() => ({
  node: null as EpicNodeRef | null,
}));

vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: (props: SandboxFrameProps) => {
    frames.byTitle.set(props.title, props);
    return <div data-testid={`page-${props.title}`} />;
  },
}));
vi.mock(
  "@/components/epic-canvas/renderers/tile-render",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/epic-canvas/renderers/tile-render")
      >();
    const { useEpicTileNavigation } =
      await import("@/hooks/epic/use-epic-tile-navigation");
    const { tileIntent: intentFor } =
      await import("@/lib/canvas/tile-open/intent");
    function ChatStandIn(): ReactNode {
      const { openTile } = useEpicTileNavigation();
      return (
        <div data-testid="chat-scroll" style={{ overflow: "auto" }}>
          <button
            type="button"
            onClick={() => {
              if (pendingOpen.node === null) return;
              openTile(
                intentFor(
                  pendingOpen.node,
                  { tabId: VIEW_TAB_ID },
                  "explicit",
                  "direct_ui",
                ),
                "user",
              );
            }}
          >
            Open from chat
          </button>
        </div>
      );
    }
    return {
      ...actual,
      renderTile: (props: Parameters<typeof actual.renderTile>[0]) =>
        props.node.type === "chat" ? <ChatStandIn /> : actual.renderTile(props),
    };
  },
);
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => mocks.client,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => null,
  useHostBinding: () => null,
}));
vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicArtifactBodyLease: () => undefined,
  useEpicTitle: () => "Epic 1",
  useEpicChatRecordListAuthoritative: () => true,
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
}));
vi.mock("@/hooks/drafts/use-tab-draft-mirror", () => ({
  TabDraftMirrorMount: () => null,
}));
vi.mock("@/components/epic-canvas/renderers/browser-sessions-provider", () => ({
  BrowserOpenSessionsProvider: (props: { readonly children: ReactNode }) =>
    props.children,
  BrowserSessionsHostProvider: (props: { readonly children: ReactNode }) =>
    props.children,
  BrowserSessionsHostBoundary: (props: { readonly children: ReactNode }) =>
    props.children,
}));
vi.mock("@/hooks/identity/use-host-team-people", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/identity/use-host-team-people")
  >()),
  HostTeamPeopleProvider: (props: { readonly children: ReactNode }) =>
    props.children,
}));
vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => ({ status: "reachable", hostLabel: HOST_ID }),
  resolvedHostLabel: (r: { status: string; hostLabel: string | null }) =>
    r.status === "checking" ? null : r.hostLabel,
}));
vi.mock("@/hooks/agent/use-agent-reference-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/agent/use-agent-reference-query")
  >()),
  useReconfirmedAddressOwner: () => null,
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
  useCloudChatViewerId: () => "viewer-1",
  cloudChatListAuthorizesRecordSweep: () => false,
}));
vi.mock("@/components/epic-canvas/canvas/tab-strip", () => ({
  TabIcon: () => null,
  WorkerTabIcon: () => null,
  TabStrip: () => null,
}));
vi.mock("@/components/epic-canvas/mobile/mobile-tab-switcher-mount", () => ({
  MobileTabSwitcherMount: () => null,
}));
vi.mock("@/components/epic-canvas/mobile/mobile-task-panel-drawer", () => ({
  MobileTaskPanelDrawer: () => null,
}));

function SystemBackMount(): null {
  useSystemBack();
  return null;
}

const CHAT: EpicCanvasTileRef = {
  id: "chat-1",
  instanceId: "chat-instance",
  type: "chat",
  name: "Chat",
  hostId: HOST_ID,
};

/**
 * The app keeps each artifact's page by its id for as long as it runs, so
 * every test has artifacts of its own.
 */
function htmlRef(name: string): EpicNodeRef {
  const id = `${name}-${crypto.randomUUID()}`;
  return {
    id,
    instanceId: `${id}-instance`,
    type: "html",
    name,
    hostId: HOST_ID,
  };
}

let PLAN: EpicNodeRef;
let NOTE: EpicNodeRef;

function htmlArtifact(
  { id, name }: EpicNodeRef,
  pages: readonly string[],
): ArtifactProjection {
  return {
    id,
    kind: "html",
    title: name,
    layout: "folder",
    folderName: name,
    parentId: null,
    artifactRoomId: null,
    createdAt: 0,
    updatedAt: 0,
    status: null,
    createdManually: false,
    head: {
      capturedAt: 0,
      files: Object.fromEntries(
        pages.map((page) => [
          page,
          {
            sha256: "a".repeat(64),
            byteLength: 10,
            mediaType: "text/html",
            status: "published" as const,
          },
        ]),
      ),
    },
  };
}

function hrefFor(instanceId: string): string {
  return `/epics/${EPIC_ID}/${VIEW_TAB_ID}?focusPaneId=${PANE_ID}&focusTileInstanceId=${instanceId}`;
}

let shell: ShellFormHarness;

beforeEach(() => {
  PLAN = htmlRef("plan");
  NOTE = htmlRef("note");
  shell = installShellForm(SHELL_WIDTH_MENU);
  shell.set({ width: 390, portrait: true });
  setMobileApp(true);
  window.localStorage.clear();
  recordNegotiatedHostMethods(HOST_ID, ["epic.readArtifactObject"]);
  mocks.client = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "epic.listCommentThreads": () => ({ threads: [] }),
    },
  }).client;
});

afterEach(() => {
  cleanup();
  shell.dispose();
  setMobileApp(false);
  resetNegotiatedManifests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  resetTileSurfaceMembershipForTesting();
  resetTileSurfaceEnvironmentRegistryForTesting();
  resetTileSurfaceGeometryCoordinatorForTesting();
  window.localStorage.clear();
  frames.byTitle.clear();
  pendingOpen.node = null;
  mocks.client = null;
});

/** The canvas holds `tiles`, with `shown` on screen. */
function seedCanvas(
  tiles: readonly EpicCanvasTileRef[],
  shown: EpicCanvasTileRef,
): void {
  useEpicCanvasStore.setState({
    tabsById: {
      [VIEW_TAB_ID]: { tabId: VIEW_TAB_ID, epicId: EPIC_ID, name: "Epic 1" },
    },
    openTabOrder: [VIEW_TAB_ID],
    activeTabId: VIEW_TAB_ID,
    canvasByTabId: {
      [VIEW_TAB_ID]: {
        root: {
          kind: "pane",
          id: PANE_ID,
          tabInstanceIds: tiles.map((tile) => tile.instanceId),
          activeTabId: shown.instanceId,
          previewTabId: null,
          activationHistory: [shown.instanceId],
        },
        activePaneId: PANE_ID,
        tilesByInstanceId: Object.fromEntries(
          tiles.map((tile) => [tile.instanceId, tile]),
        ),
        sizesByGroupId: {},
      },
    },
  });
  useTabsStore.setState({
    items: [
      { kind: "tab", id: "strip-1", ref: { kind: "epic", id: VIEW_TAB_ID } },
    ],
    activeItemId: "strip-1",
    stripOrder: [{ kind: "epic", id: VIEW_TAB_ID }],
  });
}

/**
 * The phone view under a router on `history` and the real `useSystemBack`
 * listener. A step through the history puts the tile its address names on
 * screen, as the task route does.
 */
async function mountView(history: RouterHistory) {
  const systemBack = new FakeSystemBack();
  const rootRoute = createRootRoute({ component: () => null });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/epics/$epicId/$tabId",
      }),
    ]),
    history,
  });
  await router.load();
  const unsubscribe = history.subscribe(() => {
    void router.load();
    const target = parseNestedFocusTargetFromHref(history.location.href);
    if (target?.tileInstanceId === undefined) return;
    useEpicCanvasStore
      .getState()
      .setActiveTileTab(VIEW_TAB_ID, target.paneId, target.tileInstanceId);
  });
  const session = openStoreForTest({
    epicId: EPIC_ID,
    userId: "viewer-1",
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  const artifacts = [
    htmlArtifact(PLAN, ["index.html", "tech.html"]),
    htmlArtifact(NOTE, ["index.html"]),
  ];
  session.store.setState({
    snapshotLoaded: true,
    artifacts: {
      allIds: artifacts.map((artifact) => artifact.id),
      byId: Object.fromEntries(
        artifacts.map((artifact) => [artifact.id, artifact]),
      ),
    },
    artifactRecordMode: WHOLE_LIST_MODE,
    artifactRecordDisplayMode: WHOLE_LIST_MODE,
  });
  onTestFinished(() => {
    unsubscribe();
    session.dispose();
  });
  render(
    <RunnerHostProvider runnerHost={createFakeRunnerHost({ systemBack })}>
      <RouterContextProvider router={router}>
        <QueryClientProvider client={createAppQueryClient()}>
          <TooltipProvider delayDuration={0}>
            <EpicSessionContext value={session}>
              <EpicViewTabContext value={VIEW_TAB_ID}>
                <SystemBackMount />
                <MobileEpicTileView epicId={EPIC_ID} tabId={VIEW_TAB_ID} />
                <StableTileSurfaceHost
                  renderRecordBody={renderHostedChatSurfaceBody}
                />
              </EpicViewTabContext>
            </EpicSessionContext>
          </TooltipProvider>
        </QueryClientProvider>
      </RouterContextProvider>
    </RunnerHostProvider>,
  );
  return { systemBack };
}

/** The installed app's history, on the chat. */
function appHistory(): RouterHistory {
  return createPersistentMemoryHistory(hrefFor(CHAT.instanceId), null);
}

/** A chat on screen, scrolled, from which `node` is then opened. */
async function openFromChat(history: RouterHistory, node: EpicNodeRef) {
  seedCanvas([CHAT], CHAT);
  const { systemBack } = await mountView(history);
  const chat = await screen.findByTestId("chat-scroll");
  chat.scrollTop = CHAT_SCROLL_TOP;
  pendingOpen.node = node;
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Open from chat" }));
  await screen.findByTestId(`page-${node.name}`);
  const openedId = shownInstanceId();
  return { chat, user, openedId, systemBack };
}

function shownInstanceId(): string | null {
  const root = useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.root;
  return root?.kind === "pane" ? root.activeTabId : null;
}

function row(): HTMLElement {
  return screen.getByRole("toolbar", { name: "HTML artifact controls" });
}

function back(): HTMLElement | null {
  return screen.queryByRole("button", { name: "Back" });
}

function followLink(title: string, path: string): void {
  const navigation = frames.byTitle.get(title)?.pageNavigation;
  if (navigation === undefined || navigation === null)
    throw new Error("the page takes no navigation");
  act(() => navigation.onNavigate(path));
}

/** The chat is on screen again, the same element at the same place. */
async function expectChatAsItWas(chat: HTMLElement): Promise<void> {
  await waitFor(() => expect(shownInstanceId()).toBe(CHAT.instanceId));
  expect(screen.getByTestId("chat-scroll")).toBe(chat);
  expect(chat.scrollTop).toBe(CHAT_SCROLL_TOP);
}

describe("Back on an HTML artifact tile on the phone", () => {
  it("steps the app's history back from the entry page to the chat, keeping its scroll", async () => {
    const history = appHistory();
    const go = vi.spyOn(history, "go");
    const { chat, user } = await openFromChat(history, PLAN);

    await user.click(within(row()).getByRole("button", { name: "Back" }));

    expect(go).toHaveBeenCalledWith(-1);
    await expectChatAsItWas(chat);
  });

  it("goes back a page on a subpage first, and steps history back on the next press", async () => {
    const { chat, user, openedId } = await openFromChat(appHistory(), PLAN);
    followLink("plan", "tech.html");

    await user.click(within(row()).getByRole("button", { name: "Back" }));
    expect(shownInstanceId()).toBe(openedId);
    await user.click(within(row()).getByRole("button", { name: "Back" }));

    await expectChatAsItWas(chat);
  });

  it("agrees with system back: page step on a subpage, then history back on the entry page", async () => {
    const history = appHistory();
    const go = vi.spyOn(history, "go");
    const { chat, openedId, systemBack } = await openFromChat(history, PLAN);
    followLink("plan", "tech.html");

    act(() => systemBack.press());
    expect(shownInstanceId()).toBe(openedId);
    expect(go).not.toHaveBeenCalled();
    expect(within(row()).getByRole("button", { name: "Back" })).toBeTruthy();

    act(() => systemBack.press());
    expect(go).toHaveBeenCalledWith(-1);
    expect(systemBack.minimize).not.toHaveBeenCalled();
    await expectChatAsItWas(chat);
  });

  it("steps a plain web history back when an entry sits behind", async () => {
    seedCanvas([CHAT, PLAN], PLAN);
    const history = createMemoryHistory({
      initialEntries: [hrefFor(CHAT.instanceId), hrefFor(PLAN.instanceId)],
    });
    const backSpy = vi.spyOn(history, "back");
    await mountView(history);
    await screen.findByTestId("page-plan");

    const user = userEvent.setup();
    await user.click(within(row()).getByRole("button", { name: "Back" }));

    expect(backSpy).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(shownInstanceId()).toBe(CHAT.instanceId));
  });
});

describe("Back with no restorable history target behind", () => {
  it.each([
    {
      name: "a restored tab at index 0",
      history: () =>
        createPersistentMemoryHistory(hrefFor(PLAN.instanceId), null),
    },
    {
      name: "a cold-restored tab addressed as the landing",
      history: () => createPersistentMemoryHistory("/", null),
    },
    {
      name: "a plain web history with nothing behind",
      history: () =>
        createMemoryHistory({ initialEntries: [hrefFor(PLAN.instanceId)] }),
    },
  ])(
    "hides Back on the entry page and lets system back minimize for $name",
    async ({ history }) => {
      seedCanvas([CHAT, PLAN], PLAN);
      const { systemBack } = await mountView(history());
      await screen.findByTestId("page-plan");

      expect(back()).toBeNull();
      act(() => systemBack.press());
      expect(systemBack.minimize).toHaveBeenCalledTimes(1);

      followLink("plan", "tech.html");
      expect(back()).not.toBeNull();
    },
  );

  it("hides Back on the entry page in the secondary slot even with history behind, while keeping subpage Back", async () => {
    shell.set({ width: 1180, portrait: false });
    const history = createPersistentMemoryHistory(
      hrefFor(NOTE.instanceId),
      null,
    );
    history.push(hrefFor(CHAT.instanceId));
    seedCanvas([NOTE, CHAT, PLAN], CHAT);
    useEpicCanvasStore.getState().setMobileSecondaryTile(VIEW_TAB_ID, {
      instanceId: PLAN.instanceId,
      transient: false,
    });
    await mountView(history);
    const secondTile = await screen.findByTestId("mobile-epic-second-tile");
    const secondRow = within(secondTile).getByRole("toolbar", {
      name: "HTML artifact controls",
    });

    expect(
      within(secondRow).queryByRole("button", { name: "Back" }),
    ).toBeNull();

    followLink("plan", "tech.html");
    const subpageBack = within(secondRow).getByRole("button", { name: "Back" });
    const user = userEvent.setup();
    await user.click(subpageBack);

    expect(
      within(secondRow).queryByRole("button", { name: "Back" }),
    ).toBeNull();
  });
});

describe("an artifact of one page", () => {
  it("has no row of its own; with history behind, Back leads the tile bar", async () => {
    const { chat, user } = await openFromChat(appHistory(), NOTE);

    expect(
      screen.queryByRole("toolbar", { name: "HTML artifact controls" }),
    ).toBeNull();
    const button = screen.getByRole("button", { name: "Back" });
    const name = screen.getByText("note");
    expect(
      button.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    await user.click(button);

    await expectChatAsItWas(chat);
  });

  it("has no Back in the tile bar with nothing behind in history", async () => {
    seedCanvas([CHAT, NOTE], NOTE);
    await mountView(
      createPersistentMemoryHistory(hrefFor(NOTE.instanceId), null),
    );
    await screen.findByRole("button", { name: "More actions" });

    expect(back()).toBeNull();
  });
});
