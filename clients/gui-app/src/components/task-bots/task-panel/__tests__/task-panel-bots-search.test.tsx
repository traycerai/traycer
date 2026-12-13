import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type {
  MockHandlerMap,
  MockMethodHandler,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  ChatSearchMessageMatch,
  ChatSearchResponse,
} from "@traycer/protocol/host/chat-search/schemas";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TooltipsSuppressedProvider } from "@/components/ui/tooltip-wrapper";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { useChatSearchStore } from "@/stores/chat-search/chat-search-store";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes, findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import { requestSidebarNodeReveal } from "@/stores/epics/sidebar-node-reveal-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { TaskPanelDrawerContext } from "../task-panel-drawer-context";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { TaskPanelScrollerContext } from "../task-rail-context";
import { projectTreeSlice } from "@/stores/epics/open-epic/projection-helpers";
import { chatTreeLayout } from "@/__tests__/chat-tree-virtual-layout";
import { setCloudChats } from "@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks";
import { teammateTaskBots, type TeammateTaskBot } from "../teammate-task-chats";
import { TeammateTaskBotsContext } from "../use-teammate-task-bots";
import { useOpenTaskBots } from "../use-task-bots";
import type { TaskBotState } from "../task-bots-model";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";

const navigateSpy = vi.hoisted(() => vi.fn<(...args: unknown[]) => void>());
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigateSpy,
}));

// jsdom has no layout, so the matching workers' rows are drawn by the stand-in
// virtualizer, and the tree's host hooks answer for one reachable computer.
vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (await import("@/__tests__/chat-tree-virtual-layout")).mockReactVirtual(
    importOriginal,
  ),
);
// A matching worker's row opens its tile through the task's navigation, which
// the router owns; the row's claim is the tile it asks for.
const tileNavigation = vi.hoisted(() => ({
  openTile: vi.fn<(intent: unknown, origin: unknown) => void>(),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => tileNavigation,
}));
// The Bots heading's ⋯ menu resolves where "Add agent" would start a chat,
// which asks for a computer's client; none of this suite's claims go through one.
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) =>
  (
    await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
  ).hostClientForHostIdMock(importOriginal),
);
vi.mock(
  "@/hooks/epic/use-task-hosts-view",
  async () =>
    (
      await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
    ).taskHostsViewMock,
);
vi.mock(
  "@/hooks/pr/use-owner-pr-references",
  async () =>
    (
      await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
    ).ownerPrReferencesMock,
);
vi.mock(
  "@/hooks/notifications/use-fleet-notification-indicators",
  async (importOriginal) =>
    (
      await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
    ).notificationIndicatorsMock(importOriginal),
);
vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) =>
  (
    await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
  ).hostReachabilityMock(importOriginal),
);
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) =>
  (
    await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
  ).cloudChatQueriesMock(importOriginal),
);

vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Dana",
}));

// The debounce is the only timing the search adds; passing the value through
// makes each request follow its keystroke.
vi.mock("@/hooks/ui/use-debounced-value", () => ({
  useDebouncedValue: <T,>(value: T) => value,
}));

const EPIC_ID = "task-search-component";
const HOST_ID = mockLocalHostEntry.hostId;
const OWNER_ID = "task-search-owner";
const BOT_ID = "task-search-bot";
const THREAD_ID = "task-search-thread";
const AGENT_ID = "task-search-agent";
const STRAY_ID = "task-search-stray";
const FARAWAY_ID = "task-search-faraway";
const OTHER_HOST_ID = "other-host";

let queryClient: QueryClient;
let searchHandler: MockMethodHandler<HostRpcRegistry, "chat.search">;
let client: HostClient<HostRpcRegistry>;
let tabId = "";
let teammates: ReadonlyArray<TeammateTaskBot> = [];
let inDrawer = false;
let tooltipsSuppressed = false;
let sessionHostId = HOST_ID;

/** What each `chat.search` request asked, in arrival order. */
let requests: Array<{
  readonly query: string;
  readonly tiers: ReadonlyArray<string> | null;
}> = [];

function messageMatch(
  chatId: string,
  tier: "user" | "assistant",
  text: string,
): ChatSearchMessageMatch {
  return {
    epicId: EPIC_ID,
    ownerUserId: OWNER_ID,
    chatId,
    title: chatId === STRAY_ID ? "Stray chat" : "Needle helper",
    lifecycleState: "active",
    updatedAt: 1,
    matchCount: 1,
    best: {
      messageId: `${chatId}-message`,
      tier,
      createdAt: 1,
      interAgent: false,
      truncated: false,
      snippet: { text, highlights: [] },
    },
    messages: [],
  };
}

function warmTask(): void {
  warmEpic(EPIC_ID, [
    chatProjection(BOT_ID, {
      title: "Needle helper",
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "bot",
    }),
    chatProjection(THREAD_ID, {
      title: "Zeta review",
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "thread",
      threadOf: BOT_ID,
    }),
    chatProjection(AGENT_ID, {
      title: "Omega runner",
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "agent",
      parentId: BOT_ID,
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST_ID);
  const { chats, artifacts } = handle.store.getState();
  handle.store.setState({
    snapshotLoaded: true,
    permissionRole: "editor",
    tree: projectTreeSlice(artifacts, chats),
  });
  tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
}

/** The task panel's scroller, which the matching workers' rows are drawn in. */
function ScrollerHolder(props: { readonly children: ReactNode }): ReactNode {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  return (
    <div ref={setScroller}>
      <TaskPanelScrollerContext value={scroller}>
        {props.children}
      </TaskPanelScrollerContext>
    </div>
  );
}

function Panel(): ReactNode {
  const bots = useOpenTaskBots(EPIC_ID);
  return (
    <TeammateTaskBotsContext value={teammates}>
      <TaskPanelDrawerContext value={inDrawer ? () => undefined : null}>
        <ScrollerHolder>
          <TaskPanelBotsTab
            epicId={EPIC_ID}
            tabId={tabId}
            sessionHostId={sessionHostId}
            bots={bots}
            frontBotId={null}
          />
        </ScrollerHolder>
      </TaskPanelDrawerContext>
    </TeammateTaskBotsContext>
  );
}

function Providers(props: { readonly children: ReactNode }): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <TooltipsSuppressedProvider value={tooltipsSuppressed}>
          <EpicSessionContext.Provider value={handle}>
            <EpicSessionHostClientContext.Provider value={client}>
              <EpicViewTabContext.Provider value={tabId}>
                {props.children}
              </EpicViewTabContext.Provider>
            </EpicSessionHostClientContext.Provider>
          </EpicSessionContext.Provider>
        </TooltipsSuppressedProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function renderPanel(): void {
  render(<Panel />, { wrapper: Providers });
}

function searchInput(): HTMLInputElement {
  const input = screen.getByTestId("task-panel-bots-search-input");
  if (!(input instanceof HTMLInputElement)) {
    throw new Error("the search field is not an input");
  }
  return input;
}

function answer(
  messages: ReadonlyArray<ChatSearchMessageMatch>,
): ChatSearchResponse {
  return {
    chatMatches: [],
    chatNextCursor: null,
    messageMatches: [...messages],
    messageNextCursor: null,
    indexState: "complete",
  };
}

/** Answers every request with `messages`, whatever kinds of text it asked for. */
function setMessageMatches(
  messages: ReadonlyArray<ChatSearchMessageMatch>,
): void {
  searchHandler = () => answer(messages);
}

/** Answers the request for the person's own words and the one for all text apart. */
function setMessageMatchesByTiers(
  ownWords: ReadonlyArray<ChatSearchMessageMatch>,
  allText: ReadonlyArray<ChatSearchMessageMatch>,
): void {
  searchHandler = (params) =>
    answer(params.tiers === null ? allText : ownWords);
}

/** Resolves once `count` requests have arrived and every one has been answered. */
async function answered(count: number): Promise<void> {
  await waitFor(() => {
    expect(requests).toHaveLength(count);
    expect(queryClient.isFetching()).toBe(0);
  });
}

/** Puts `text` in the box as one edit, so the host sees only that query. */
async function enterQuery(user: UserEvent, text: string): Promise<void> {
  await user.click(searchInput());
  await user.paste(text);
}

function resultNamed(name: string | RegExp): HTMLElement {
  return screen.getByRole("button", { name });
}

function sidePaneChatIds(): string[] {
  const canvasStore = useEpicCanvasStore.getState();
  const canvas = canvasStore.canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("the task has no canvas");
  const pane = findPaneByRole(canvas.root, "threads");
  if (pane === null) return [];
  return pane.tabInstanceIds.flatMap((instanceId) => {
    const tile = canvas.tilesByInstanceId[instanceId];
    return tile === undefined ? [] : [tile.id];
  });
}

beforeEach(() => {
  chatTreeLayout.reset();
  setCloudChats([]);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  warmTask();
  const handlers: MockHandlerMap<HostRpcRegistry> = {
    "chat.search": (params) => {
      requests.push({ query: params.query, tiers: params.tiers });
      return searchHandler(params);
    },
  };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "task-bots-search",
    handlers,
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === HOST_ID ? mockLocalHostEntry : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  client = spine.createRequester(mockLocalHostEntry);
  recordNegotiatedHostManifest(HOST_ID, {
    "chat.search": { major: 1, minor: 0 },
  });
  requests = [];
  teammates = [];
  inDrawer = false;
  tooltipsSuppressed = false;
  sessionHostId = HOST_ID;
  navigateSpy.mockReset();
  tileNavigation.openTile.mockReset();
  setMessageMatches([]);
  useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
});

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
  coolAllEpics();
  queryClient.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useChatSearchStore.getState().resetForTests();
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  resetNegotiatedManifests();
});

function teammateRow(
  chatId: string,
  extra: Partial<CloudChatSummaryV13>,
): CloudChatSummaryV13 {
  return {
    identity: { taskId: EPIC_ID, chatId, ownerUserId: "dana-user" },
    ownerHostId: "dana-host",
    createdAt: 100,
    visibility: "task",
    title: `Title of ${chatId}`,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 200,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    ...extra,
  };
}

describe("TaskPanelBotsTab task search", () => {
  it("shows the Bots list while blank, replaces it with title matches, and restores it when cleared", async () => {
    const user = userEvent.setup();
    renderPanel();
    expect(screen.getByText("Bots", { exact: true })).toBeTruthy();
    expect(screen.getByTestId("task-panel-bot-row").textContent).toContain(
      "Needle helper",
    );

    const input = searchInput();
    await user.type(input, "Needle");
    expect(await screen.findByText("Results", { exact: true })).toBeTruthy();
    expect(screen.queryByText("Bots", { exact: true })).toBeNull();
    expect(
      screen.getByTestId("task-panel-bots-search-result").textContent,
    ).toContain("Needle helper");

    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(await screen.findByText("Bots", { exact: true })).toBeTruthy();
    expect(screen.getByTestId("task-panel-bot-row").textContent).toContain(
      "Needle helper",
    );
  });

  it("clears and handles Escape only when the field is nonblank", async () => {
    const user = userEvent.setup();
    renderPanel();
    const input = searchInput();
    await user.type(input, "needle");
    await user.keyboard("{Escape}");
    expect(input.value).toBe("");
    expect(await screen.findByText("Bots", { exact: true })).toBeTruthy();
  });

  it("leaves Escape in an empty field to the element around the panel", async () => {
    const user = userEvent.setup();
    const heard = vi.fn<(key: string) => void>();
    render(
      <div
        role="toolbar"
        aria-label="Panel host"
        tabIndex={-1}
        onKeyDown={(event) => {
          heard(event.key);
        }}
      >
        <Panel />
      </div>,
      { wrapper: Providers },
    );
    searchInput().focus();
    await user.keyboard("{Escape}");
    expect(heard).toHaveBeenCalledWith("Escape");
  });

  it("opens a message hit and stores its transcript jump under the session host and chat", async () => {
    const user = userEvent.setup();
    setMessageMatchesByTiers(
      [messageMatch(BOT_ID, "user", "the matching passage")],
      [],
    );
    renderPanel();
    await user.type(searchInput(), "passage");
    await user.click(
      await screen.findByTestId("task-panel-bots-search-message"),
    );
    const canvasStore = useEpicCanvasStore.getState();
    const openedTabId = canvasStore.resolveTabIdForEpic(EPIC_ID);
    expect(openedTabId).not.toBeNull();
    const canvas = canvasStore.canvasByTabId[openedTabId ?? ""];
    expect(canvas).toBeDefined();
    const botsPane = collectPanes(canvas?.root ?? null).find(
      (pane) => pane.role === "bots",
    );
    expect(botsPane).toBeDefined();
    expect(
      Object.values(canvas?.tilesByInstanceId ?? {}).some(
        (tile) => tile?.id === BOT_ID,
      ),
    ).toBe(true);
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_ID, BOT_ID)
      ]?.target,
    ).toEqual({ kind: "message", messageId: `${BOT_ID}-message` });
  });

  it("shows the loading row while the host handler is pending", async () => {
    const user = userEvent.setup();
    searchHandler = () => new Promise<ChatSearchResponse>(() => undefined);
    renderPanel();
    await user.type(searchInput(), "pending");
    expect(
      await screen.findByTestId("task-panel-bots-search-loading"),
    ).toBeTruthy();
  });

  it("shows both empty messages when titles and message search have no matches", async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.type(searchInput(), "absent");
    // The second line comes once the host has answered with nothing.
    await screen.findByText("…and no messages match.");
    const empty = within(screen.getByTestId("task-panel-bots-search-empty"));
    expect(empty.getByText("No bots or chats match your search.")).toBeTruthy();
    expect(empty.getByText("…and no messages match.")).toBeTruthy();
    expect(empty.getByRole("button", { name: /^All tasks/ })).toBeTruthy();
  });

  it("renders a chat search handler error in an alert", async () => {
    const user = userEvent.setup();
    // A refusal the search does not retry, so the first answer is the one shown.
    searchHandler = () => {
      throw new HostRpcError({
        code: "E_INVALID_ARGUMENT",
        message: "Host unavailable",
        requestId: "task-bots-search",
        method: "chat.search",
        fatalDetails: null,
      });
    };
    renderPanel();
    await user.type(searchInput(), "failure");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Host unavailable",
    );
  });

  it("shows unsupported message search while keeping title results", async () => {
    const user = userEvent.setup();
    resetNegotiatedManifests();
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 6 },
    });
    renderPanel();
    await user.type(searchInput(), "Needle");
    expect(
      await screen.findByTestId("task-panel-bots-search-unsupported"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("task-panel-bots-search-result").textContent,
    ).toContain("Needle helper");
  });

  it("asks once for the person's own words and once for all text", async () => {
    const user = userEvent.setup();
    setMessageMatchesByTiers(
      [messageMatch(BOT_ID, "user", "the matching passage")],
      [],
    );
    renderPanel();
    await enterQuery(user, "passage");
    await screen.findByTestId("task-panel-bots-search-message");
    await answered(2);
    expect(requests.map((request) => request.tiers)).toEqual([["user"], null]);
  });

  it("shows no message line for a bot whose only hit is assistant text", async () => {
    const user = userEvent.setup();
    setMessageMatchesByTiers(
      [],
      [messageMatch(BOT_ID, "assistant", "the matching passage")],
    );
    renderPanel();
    await enterQuery(user, "Needle");
    await screen.findByTestId("task-panel-bots-search-result");
    await answered(2);
    expect(screen.queryByTestId("task-panel-bots-search-message")).toBeNull();
  });

  it("shows the message line of a bot's own-words hit", async () => {
    const user = userEvent.setup();
    setMessageMatchesByTiers(
      [messageMatch(BOT_ID, "user", "the matching passage")],
      [messageMatch(BOT_ID, "assistant", "an assistant reply")],
    );
    renderPanel();
    await user.type(searchInput(), "Needle");
    expect(
      (await screen.findByTestId("task-panel-bots-search-message")).textContent,
    ).toContain("the matching passage");
  });

  it("asks the host nothing for a blank box", async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.type(searchInput(), "   ");
    expect(screen.getByText("Bots", { exact: true })).toBeTruthy();
    expect(requests).toEqual([]);
  });

  it("asks the host nothing for one character, which still matches titles", async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.type(searchInput(), "z");
    expect(
      await screen.findByTestId("task-panel-bots-search-result"),
    ).toBeTruthy();
    expect(requests).toEqual([]);
  });

  it("opens a thread result in the task's side pane", async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.type(searchInput(), "Zeta");
    await user.click(resultNamed(/^Thread of Needle helper:\s*Zeta review$/));
    expect(sidePaneChatIds()).toEqual([THREAD_ID]);
  });

  it("opens a worker that matches by title, drawn as the tree's row, as a tile of the task", async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.type(searchInput(), "Omega");
    await user.click(
      await screen.findByTestId(`epic-sidebar-item-${AGENT_ID}`),
    );
    expect(tileNavigation.openTile).toHaveBeenCalledOnce();
    const [intent, origin] = tileNavigation.openTile.mock.calls[0];
    expect(intent).toMatchObject({
      node: { id: AGENT_ID, type: "chat" },
      target: { tabId },
    });
    expect(origin).toBe("user");
  });

  it("parks the message jump of an other-chat result for the session host", async () => {
    const user = userEvent.setup();
    setMessageMatchesByTiers(
      [],
      [messageMatch(STRAY_ID, "assistant", "the matching passage")],
    );
    renderPanel();
    await user.type(searchInput(), "passage");
    await user.click(
      await screen.findByRole("button", { name: /^Chat:\s*Stray chat$/ }),
    );
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_ID, STRAY_ID)
      ]?.target,
    ).toEqual({ kind: "message", messageId: `${STRAY_ID}-message` });
  });

  it("does not open a set-aside bot's result", async () => {
    const user = userEvent.setup();
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    act(() => {
      handle.store.setState({
        chatMigration: {
          generation: "generation-1",
          seq: 1,
          result: {
            runId: 1,
            quiet: false,
            outcome: "done",
            reason: null,
            kindlessAreUpdating: false,
            exemptChatIds: [],
            uncheckedChatIds: [],
            setAsideChatIds: [{ ownerUserId: OWNER_ID, chatId: BOT_ID }],
            counts: { labelled: 0, unchecked: 0, setAside: 1, waiting: 0 },
          },
          lastFinished: null,
        },
      });
    });
    renderPanel();
    await user.type(searchInput(), "Needle");
    const row = resultNamed(/Needle helper/);
    expect((row as HTMLButtonElement).disabled).toBe(true);
    await user.click(row);
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    expect(
      Object.values(canvas?.tilesByInstanceId ?? {}).some(
        (tile) => tile?.id === BOT_ID,
      ),
    ).toBe(false);
  });

  it("keeps the newer query's answer when an older one resolves later", async () => {
    const user = userEvent.setup();
    let resolveOlder: (response: ChatSearchResponse) => void = () => undefined;
    searchHandler = (params) =>
      params.query === "pas"
        ? new Promise<ChatSearchResponse>((resolve) => {
            resolveOlder = resolve;
          })
        : answer([messageMatch(BOT_ID, "user", "newer passage")]);
    renderPanel();
    await user.type(searchInput(), "pas");
    await user.type(searchInput(), "s");
    expect(
      (await screen.findByTestId("task-panel-bots-search-message")).textContent,
    ).toContain("newer passage");
    resolveOlder(answer([messageMatch(BOT_ID, "user", "older passage")]));
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
    expect(
      screen.getByTestId("task-panel-bots-search-message").textContent,
    ).toContain("newer passage");
  });

  it("offers a computer when message search needs one", async () => {
    const user = userEvent.setup();
    sessionHostId = POOL_HOST_ID;
    renderPanel();
    await user.type(searchInput(), "Needle");
    expect(
      await screen.findByTestId("task-panel-bots-search-computer-needed"),
    ).toBeTruthy();
    expect(requests).toEqual([]);
  });

  it("shows unsupported message search when the host refuses the request", async () => {
    const user = userEvent.setup();
    searchHandler = () => {
      throw new HostRpcError({
        code: "E_HOST_UNSUPPORTED",
        message: "chat.search is not served",
        requestId: "task-bots-search",
        method: "chat.search",
        fatalDetails: null,
      });
    };
    renderPanel();
    await user.type(searchInput(), "Needle");
    expect(
      await screen.findByTestId("task-panel-bots-search-unsupported"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("task-panel-bots-search-result").textContent,
    ).toContain("Needle helper");
  });

  it("shows only the other chats' heading when only other chats match", async () => {
    const user = userEvent.setup();
    setMessageMatchesByTiers(
      [],
      [messageMatch(STRAY_ID, "assistant", "the matching passage")],
    );
    renderPanel();
    await user.type(searchInput(), "passage");
    expect(
      await screen.findByRole("region", { name: "Other chats in this task" }),
    ).toBeTruthy();
    expect(screen.queryByText("Results", { exact: true })).toBeNull();
    expect(screen.queryByTestId("task-panel-bots-search-empty")).toBeNull();
  });

  it("says no messages match when both answers hold only hits on chats the panel drops", async () => {
    const user = userEvent.setup();
    setMessageMatchesByTiers(
      [],
      [messageMatch(BOT_ID, "assistant", "the matching passage")],
    );
    renderPanel();
    await enterQuery(user, "passage");
    await screen.findByText("…and no messages match.");
    const empty = within(screen.getByTestId("task-panel-bots-search-empty"));
    expect(empty.getByText("No bots or chats match your search.")).toBeTruthy();
    expect(empty.getByText("…and no messages match.")).toBeTruthy();
  });

  it("hands the query to the all-tasks search from the empty state", async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.type(searchInput(), "absent");
    const empty = within(
      await screen.findByTestId("task-panel-bots-search-empty"),
    );
    await user.click(empty.getByRole("button", { name: /^All tasks/ }));
    const search = useChatSearchStore.getState();
    expect(search.open).toBe(true);
    expect(search.scope).toBe("all-accessible-tasks");
    expect(search.initialQuery).toBe("absent");
  });

  it("parks a message jump under the owner host of a bot on another computer", async () => {
    const user = userEvent.setup();
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const { chats } = handle.store.getState();
    act(() => {
      handle.store.setState({
        chats: {
          byId: {
            ...chats.byId,
            [FARAWAY_ID]: chatProjection(FARAWAY_ID, {
              title: "Faraway helper",
              userId: OWNER_ID,
              hostId: OTHER_HOST_ID,
              chatKind: "bot",
            }),
          },
          allIds: [...chats.allIds, FARAWAY_ID],
        },
      });
    });
    setMessageMatchesByTiers(
      [messageMatch(FARAWAY_ID, "user", "the matching passage")],
      [],
    );
    renderPanel();
    await user.type(searchInput(), "passage");
    await user.click(
      await screen.findByTestId("task-panel-bots-search-message"),
    );
    const parked = useChatTranscriptJumpStore.getState().requestsByChatId;
    expect(
      parked[chatTranscriptJumpKey(OTHER_HOST_ID, FARAWAY_ID)]?.target,
    ).toEqual({ kind: "message", messageId: `${FARAWAY_ID}-message` });
    expect(parked[chatTranscriptJumpKey(HOST_ID, FARAWAY_ID)]).toBeUndefined();
  });

  it("reads each result with its kind before its title", async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.type(searchInput(), "e");
    const results = within(
      await screen.findByRole("region", { name: "Results" }),
    );
    expect(
      results.getByRole("button", { name: /^Bot:\s*Needle helper$/ }),
    ).toBeTruthy();
    expect(
      results.getByRole("button", {
        name: /^Thread of Needle helper:\s*Zeta review$/,
      }),
    ).toBeTruthy();
    expect(
      results.getByTestId(`epic-sidebar-item-${AGENT_ID}`).textContent,
    ).toContain("Omega runner");
  });

  it("leads a worker match, drawn as the tree's row, with the worker mark and a thread result with the thread glyph", async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.type(searchInput(), "e");
    const results = within(
      await screen.findByRole("region", { name: "Results" }),
    );
    expect(
      within(results.getByTestId(`epic-sidebar-item-${AGENT_ID}`)).getByTestId(
        "worker-mark",
      ),
    ).toBeTruthy();
    const thread = results.getByRole("button", {
      name: /^Thread of Needle helper:\s*Zeta review$/,
    });
    expect(thread.querySelector(".lucide-messages-square")).not.toBeNull();
    expect(thread.querySelector(".lucide-bot-message-square")).toBeNull();
  });

  describe("the other chats' lead", () => {
    const LONE_THREAD = "task-search-lone-thread";
    const LONE_AGENT = "task-search-lone-agent";
    const ART_CHAT = "task-search-art-chat";
    const FAR_AGENT = "task-search-far-thread";

    /** Archived chats and an artifact's chat, which the Bots list places under no bot, each hit by a message. */
    async function otherChatResults(): Promise<HTMLElement> {
      const user = userEvent.setup();
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
      const { chats } = handle.store.getState();
      const added = [
        chatProjection(LONE_THREAD, {
          title: "Lone thread",
          userId: OWNER_ID,
          hostId: HOST_ID,
          chatKind: "thread",
          threadOf: BOT_ID,
          archivedAt: 9,
        }),
        chatProjection(LONE_AGENT, {
          title: "Lone agent",
          userId: OWNER_ID,
          hostId: HOST_ID,
          chatKind: "agent",
          parentId: BOT_ID,
          archivedAt: 9,
        }),
        chatProjection(ART_CHAT, {
          title: "Artifact chat",
          userId: OWNER_ID,
          hostId: HOST_ID,
          parentId: "art-1",
        }),
        chatProjection(FAR_AGENT, {
          title: "Far agent",
          userId: OWNER_ID,
          hostId: OTHER_HOST_ID,
          parentId: BOT_ID,
          archivedAt: 9,
        }),
      ];
      act(() => {
        handle.store.setState({
          chats: {
            byId: {
              ...chats.byId,
              ...Object.fromEntries(added.map((row) => [row.id, row])),
            },
            allIds: [...chats.allIds, ...added.map((row) => row.id)],
          },
          artifacts: {
            allIds: ["art-1"],
            byId: {
              "art-1": {
                id: "art-1",
                kind: "spec",
                title: "Spec",
                folderName: "spec",
                parentId: null,
                artifactRoomId: null,
                createdAt: 0,
                updatedAt: 0,
                status: null,
                createdManually: false,
              },
            },
          },
        });
      });
      const hit = (row: (typeof added)[number]): ChatSearchMessageMatch => ({
        ...messageMatch(row.id, "assistant", "the matching passage"),
        title: row.title,
      });
      // A thread is searched in the person's own words, any other chat in all text.
      setMessageMatchesByTiers(
        added.filter((row) => row.threadOf !== undefined).map(hit),
        added.filter((row) => row.threadOf === undefined).map(hit),
      );
      renderPanel();
      await user.type(searchInput(), "passage");
      return screen.findByRole("region", {
        name: "Other chats in this task",
      });
    }

    function row(region: HTMLElement, title: string): HTMLElement {
      return within(region).getByRole("button", { name: new RegExp(title) });
    }

    it("leads a thread with the thread mark and an agent with the worker mark", async () => {
      const region = await otherChatResults();
      expect(
        row(region, "Lone thread").querySelector('[data-testid="thread-mark"]'),
      ).not.toBeNull();
      expect(
        row(region, "Lone agent").querySelector('[data-testid="worker-mark"]'),
      ).not.toBeNull();
    });

    it("leads an artifact's chat with no mark", async () => {
      const region = await otherChatResults();
      const lead = row(region, "Artifact chat").firstElementChild;
      expect(lead?.querySelector("svg")).toBeNull();
    });

    it("leads an agent that states no kind, on another computer, with the lock", async () => {
      const region = await otherChatResults();
      const far = row(region, "Far agent");
      expect(far.querySelector(".lucide-lock")).not.toBeNull();
      expect(far.querySelector('[data-testid="worker-mark"]')).toBeNull();
    });
  });

  it("clears the query on a sidebar reveal request so the bot's row is back", async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.type(searchInput(), "Needle");
    await screen.findByTestId("task-panel-bots-search-result");
    act(() => {
      requestSidebarNodeReveal(tabId, BOT_ID);
    });
    expect(searchInput().value).toBe("");
    expect(screen.getByTestId("task-panel-bot-row").textContent).toContain(
      "Needle helper",
    );
  });
});

describe("TaskPanelBotsTab task search over a teammate's bots", () => {
  const NOTICE =
    "This chat is Dana's and hasn't been updated to bots yet. Ask them to update Traycer on their computer and open this task there. Until then you can read it here.";

  async function searchFor(text: string): Promise<HTMLElement> {
    const user = userEvent.setup();
    renderPanel();
    await user.type(searchInput(), text);
    return screen.findByTestId("task-panel-bots-search-result");
  }

  it("marks a teammate's not-updated bot Not updated yet, and says the notice once, with the collaborator's name, as the tooltip on focus", async () => {
    teammates = teammateTaskBots([teammateRow("their-unlabelled", {})], {
      statesKinds: true,
      artifactIds: [],
    });

    const result = await searchFor("their-unlabelled");

    expect(
      within(result).getByTestId("task-panel-not-updated").textContent,
    ).toBe("Not updated yet");
    expect(within(result).queryByText(NOTICE)).toBeNull();
    act(() => {
      within(result).getByRole("button").focus();
    });
    expect((await screen.findByRole("tooltip")).textContent).toContain(NOTICE);
  });

  it("keeps the notice for a screen reader in the result where tooltips are off", async () => {
    teammates = teammateTaskBots([teammateRow("their-unlabelled", {})], {
      statesKinds: true,
      artifactIds: [],
    });
    tooltipsSuppressed = true;

    const result = await searchFor("their-unlabelled");

    expect(within(result).getByText(NOTICE).className).toContain("sr-only");
  });

  it("shows the whole notice visibly under the mark in the phone drawer", async () => {
    teammates = teammateTaskBots([teammateRow("their-unlabelled", {})], {
      statesKinds: true,
      artifactIds: [],
    });
    inDrawer = true;

    const result = await searchFor("their-unlabelled");

    expect(within(result).getByText("Not updated yet")).toBeTruthy();
    const notice = within(result).getByText(NOTICE);
    expect(notice.className).not.toContain("sr-only");
  });

  it("keeps a labelled teammate bot's line and gives it no mark", async () => {
    teammates = teammateTaskBots(
      [teammateRow("their-labelled", { chatKind: "bot" })],
      { statesKinds: true, artifactIds: [] },
    );

    const result = await searchFor("their-labelled");

    expect(
      within(result).getByText(
        "On Dana's computer, not reachable from here. Opens read-only from the last published copy.",
      ),
    ).toBeTruthy();
    expect(within(result).queryByTestId("task-panel-not-updated")).toBeNull();
  });
});

describe("TaskPanelBotsTab a working bot's state line", () => {
  function WorkingPanel(props: { readonly agents: number }): ReactNode {
    const bots = useOpenTaskBots(EPIC_ID);
    const working: TaskBotState = { kind: "working", agents: props.agents };
    return (
      <TaskPanelBotsTab
        epicId={EPIC_ID}
        tabId={tabId}
        sessionHostId={sessionHostId}
        bots={bots.map((bot) => ({ ...bot, state: working }))}
        frontBotId={null}
      />
    );
  }

  it.each([
    [0, /: open bot$/],
    [2, /: show these workers$/],
  ] as const)("with %s workers, names the state link %s", (agents, name) => {
    render(<WorkingPanel agents={agents} />, { wrapper: Providers });
    expect(screen.getByRole("button", { name })).toBeTruthy();
  });
});

describe("TaskPanelBotsTab search lists the matching workers as the tree's rows", () => {
  const QUIET_BOT = "task-search-quiet-bot";
  const QUIET_WORKER = "task-search-quiet-worker";
  const CHILD_ID = "task-search-child";
  const THREAD_WORKER_ID = "task-search-thread-worker";

  /** Chats the task holds besides `warmTask`'s, with the tree they make. */
  function addChats(
    chats: ReadonlyArray<ReturnType<typeof chatProjection>>,
  ): void {
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const held = handle.store.getState().chats;
    const next = {
      allIds: [...held.allIds, ...chats.map((chat) => chat.id)],
      byId: {
        ...held.byId,
        ...Object.fromEntries(chats.map((chat) => [chat.id, chat])),
      },
    };
    handle.store.setState({
      chats: next,
      tree: projectTreeSlice(handle.store.getState().artifacts, next),
    });
  }

  function worker(id: string, title: string, parentId: string) {
    return chatProjection(id, {
      title,
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "agent",
      parentId,
    });
  }

  async function searchFor(text: string): Promise<void> {
    renderPanel();
    await userEvent.setup().type(searchInput(), text);
  }

  function drawnIds(): string[] {
    return Array.from(
      screen
        .getByTestId("task-panel-bots-search-results")
        .querySelectorAll<HTMLElement>("[data-sidebar-node-id]"),
      (element) => element.getAttribute("data-sidebar-node-id") ?? "",
    );
  }

  it("draws a worker that matches by title in the tree under its bot, with no list result for it", async () => {
    await searchFor("Omega");

    await screen.findByTestId(`epic-sidebar-item-${AGENT_ID}`);
    expect(drawnIds()).toEqual([BOT_ID, AGENT_ID]);
    expect(screen.queryByTestId("task-panel-bots-search-result")).toBeNull();
  });

  it("lists only the bots that hold a match, each open", async () => {
    addChats([
      chatProjection(QUIET_BOT, {
        title: "Quiet helper",
        userId: OWNER_ID,
        hostId: HOST_ID,
        chatKind: "bot",
      }),
      worker(QUIET_WORKER, "Unrelated runner", QUIET_BOT),
    ]);
    await searchFor("Omega");

    await screen.findByTestId(`epic-sidebar-item-${AGENT_ID}`);
    expect(drawnIds()).toEqual([BOT_ID, AGENT_ID]);
    expect(screen.queryByText("Quiet helper")).toBeNull();
    expect(screen.queryByText("Unrelated runner")).toBeNull();
  });

  it("keeps the worker and thread ancestors above a match as its path", async () => {
    addChats([
      worker(CHILD_ID, "Sigma subtask", AGENT_ID),
      worker(THREAD_WORKER_ID, "Sigma review step", THREAD_ID),
    ]);
    await searchFor("Sigma");

    await screen.findByTestId(`epic-sidebar-item-${CHILD_ID}`);
    expect(drawnIds()).toEqual([
      BOT_ID,
      AGENT_ID,
      CHILD_ID,
      THREAD_ID,
      THREAD_WORKER_ID,
    ]);
  });

  it("counts a tree match in the heading and the status line, and draws no empty state for it", async () => {
    await searchFor("Omega");

    await screen.findByTestId(`epic-sidebar-item-${AGENT_ID}`);
    expect(
      within(screen.getByRole("region", { name: "Results" })).getByText("1", {
        selector: "span",
      }),
    ).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("1 result.");
    expect(screen.queryByTestId("task-panel-bots-search-empty")).toBeNull();
  });

  it("gives a matching worker its row menu, so it can be acted on where it is found", async () => {
    await searchFor("Omega");

    const row = await screen.findByTestId(`epic-sidebar-item-${AGENT_ID}`);
    expect(screen.getByTestId(`epic-sidebar-more-${AGENT_ID}`)).toBeTruthy();
    expect(row.getAttribute("aria-roledescription")).toBe("draggable");
  });

  it("draws a teammate's cloud worker that matches by title under its bot", async () => {
    const THEIR_BOT = teammateRow("their-bot", {
      chatKind: "bot",
      title: "Dana's bot",
    });
    const THEIR_WORKER = teammateRow("their-worker", {
      chatKind: "agent",
      parentChatId: "their-bot",
      title: "Pelican fixer",
    });
    setCloudChats([THEIR_BOT, THEIR_WORKER]);
    teammates = teammateTaskBots([THEIR_BOT, THEIR_WORKER], {
      statesKinds: true,
      artifactIds: [],
    });
    await searchFor("Pelican");

    await screen.findByTestId("epic-sidebar-cloud-item-their-worker");
    const results = screen.getByTestId("task-panel-bots-search-results");
    expect(
      within(results).getByTestId("task-panel-teammate-bot-row").textContent,
    ).toContain("Dana's bot");
    expect(within(results).queryByText("Without a bot")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("1 result.");
  });
});
