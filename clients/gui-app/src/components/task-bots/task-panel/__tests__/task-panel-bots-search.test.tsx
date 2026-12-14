import type { ReactNode } from "react";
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
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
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
import { requestPanelChatReveal } from "@/stores/epics/sidebar-node-reveal-store";
import { revealChatInTaskPanel } from "../task-panel-reveal";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ArchivedTaskBot, TaskThreadSummary } from "../task-bots-model";
import { TaskPanelDrawerContext } from "../task-panel-drawer-context";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { teammateTaskBots, type TeammateTaskBot } from "../teammate-task-chats";
import { TeammateTaskBotsContext } from "../use-teammate-task-bots";
import { useOpenTaskBots } from "../use-task-bots";
import type { TaskBotState } from "../task-bots-model";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

const listBuild = vi.hoisted(() => ({
  threadSorts: 0,
  archivedDerivations: 0,
}));
vi.mock("../task-bots-model", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../task-bots-model")>();
  return {
    ...actual,
    archivedTaskBots: (
      ...args: Parameters<typeof actual.archivedTaskBots>
    ): ReadonlyArray<ArchivedTaskBot> => {
      listBuild.archivedDerivations += 1;
      return actual.archivedTaskBots(...args);
    },
  };
});
vi.mock("../task-thread-state", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../task-thread-state")>();
  return {
    ...actual,
    newestStartedFirst: (
      ...args: Parameters<typeof actual.newestStartedFirst>
    ): ReadonlyArray<TaskThreadSummary> => {
      listBuild.threadSorts += 1;
      return actual.newestStartedFirst(...args);
    },
  };
});

// Passthrough over the real classifier that counts the chats it reads.
const classified = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/lib/bots-in-tasks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/bots-in-tasks")>();
  return {
    ...actual,
    classifyTaskChat: (...args: Parameters<typeof actual.classifyTaskChat>) => {
      classified.count += 1;
      return actual.classifyTaskChat(...args);
    },
  };
});

const navigateSpy = vi.hoisted(() => vi.fn<(...args: unknown[]) => void>());
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigateSpy,
}));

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
  readonly roleFilter: string;
  readonly cursor: string | null;
}> = [];

function messageMatch(
  chatId: string,
  tier: "user" | "assistant" | "reply",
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
  handle.store.setState({ snapshotLoaded: true });
  tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
}

function Panel(): ReactNode {
  const bots = useOpenTaskBots(EPIC_ID);
  return (
    <TeammateTaskBotsContext value={teammates}>
      <TaskPanelDrawerContext value={inDrawer ? () => undefined : null}>
        <TaskPanelBotsTab
          epicId={EPIC_ID}
          tabId={tabId}
          sessionHostId={sessionHostId}
          bots={bots}
          frontBotId={null}
        />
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

function putBots(count: number): void {
  const bots = Array.from({ length: count }, (_, index) =>
    chatProjection(index === 0 ? BOT_ID : `${BOT_ID}-${String(index)}`, {
      title: index === 0 ? "Needle helper" : `Helper ${String(index)}`,
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "bot",
    }),
  );
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    handle.store.setState({
      chats: {
        allIds: bots.map((bot) => bot.id),
        byId: Object.fromEntries(bots.map((bot) => [bot.id, bot])),
      },
    });
  });
}

/** `count` bots titled "Conductor 0000", "Conductor 0001", … as the task's chats. */
function putConductorBots(count: number): void {
  const bots = Array.from({ length: count }, (_, index) =>
    chatProjection(conductorId(index), {
      title: `Conductor ${String(index).padStart(4, "0")}`,
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "bot",
    }),
  );
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    handle.store.setState({
      chats: {
        allIds: bots.map((bot) => bot.id),
        byId: Object.fromEntries(bots.map((bot) => [bot.id, bot])),
      },
    });
  });
}

function conductorId(index: number): string {
  return `conductor-${String(index).padStart(4, "0")}`;
}

/** The result rows the search list has mounted, in document order. */
function mountedResults(): HTMLElement[] {
  return screen.queryAllByTestId("task-panel-bots-search-result");
}

function positions(): number[] {
  return mountedResults().map((row) =>
    Number(row.getAttribute("aria-posinset")),
  );
}

function visibleBotIds(): string[] {
  return screen
    .queryAllByTestId("task-panel-bot-row")
    .map((row) => row.getAttribute("data-chat-id") ?? "");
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

/** Answers every request with `messages`. */
function setMessageMatches(
  messages: ReadonlyArray<ChatSearchMessageMatch>,
): void {
  searchHandler = () => answer(messages);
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
  taskPanelLayout.reset();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  warmTask();
  const handlers: MockHandlerMap<HostRpcRegistry> = {
    "chat.search": (params) => {
      requests.push({
        query: params.query,
        tiers: params.tiers,
        roleFilter: params.roleFilter,
        cursor: params.messageCursor,
      });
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
  setMessageMatches([]);
  listBuild.threadSorts = 0;
  listBuild.archivedDerivations = 0;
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
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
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
  it("skips building hidden rows during search and restores the built list when cleared", async () => {
    const user = userEvent.setup();
    putBots(180);
    taskPanelLayout.setViewport(240);
    renderPanel();
    expect(screen.getByText("Bots", { exact: true })).toBeTruthy();
    const needleRow = screen
      .getAllByTestId("task-panel-bot-row")
      .find((row) => row.textContent.includes("Needle helper"));
    if (needleRow === undefined)
      throw new Error("the matching bot row is missing");
    expect(needleRow.textContent).toContain("Needle helper");
    const initialIds = visibleBotIds();
    expect(initialIds.length).toBeLessThan(180);
    expect(initialIds.length).toBeGreaterThan(1);
    expect(listBuild.archivedDerivations).toBe(0);
    act(() =>
      useLeftPanelStore
        .getState()
        .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.All),
    );
    expect(listBuild.archivedDerivations).toBeGreaterThan(0);

    taskPanelLayout.scrollTo(1_800);
    const scrolledIds = visibleBotIds();
    expect(scrolledIds).not.toContain(initialIds[1]);
    expect(scrolledIds.length).toBeGreaterThan(0);
    const listBuildsBeforeSearch = listBuild.threadSorts;
    const archivesBeforeSearch = listBuild.archivedDerivations;
    expect(listBuildsBeforeSearch).toBeGreaterThan(0);

    const input = searchInput();
    await user.type(input, "Needle");
    expect(await screen.findByText("Results", { exact: true })).toBeTruthy();
    expect(screen.queryByText("Bots", { exact: true })).toBeNull();
    expect(
      screen.getByTestId("task-panel-bots-search-result").textContent,
    ).toContain("Needle helper");
    expect(visibleBotIds()).toEqual([]);
    expect(listBuild.threadSorts).toBe(listBuildsBeforeSearch);
    expect(listBuild.archivedDerivations).toBe(archivesBeforeSearch);
    expect(screen.getByTestId("task-panel-bots-search-input")).toBe(input);

    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(await screen.findByText("Bots", { exact: true })).toBeTruthy();
    expect(visibleBotIds().length).toBeGreaterThan(0);
    // The task's chats did not change, so the list comes back as built.
    expect(listBuild.threadSorts).toBe(listBuildsBeforeSearch);
    expect(listBuild.archivedDerivations).toBe(archivesBeforeSearch);
    expect(screen.getByTestId("task-panel-bots-search-input")).toBe(input);
    expect(document.activeElement).toBe(input);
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
    setMessageMatches([messageMatch(BOT_ID, "user", "the matching passage")]);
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

  it("opens a bot's reply hit on a 1.1 host and stores its transcript jump to the bot's message", async () => {
    const user = userEvent.setup();
    recordNegotiatedHostManifest(HOST_ID, {
      "chat.search": { major: 1, minor: 1 },
    });
    setMessageMatches([messageMatch(BOT_ID, "reply", "the release shipped")]);
    renderPanel();
    await user.type(searchInput(), "shipped");
    const line = await screen.findByTestId("task-panel-bots-search-message");
    expect(line.getAttribute("aria-label")).toBe(
      "From the bot: the release shipped",
    );
    await user.click(line);
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_ID, BOT_ID)
      ]?.target,
    ).toEqual({
      kind: "person-reply",
      messageId: `${BOT_ID}-message`,
      snippet: "the release shipped",
      at: 0,
    });
  });

  it("labels every line of an expanded bot result by who wrote it, and opens the reply line as a person-reply jump", async () => {
    const user = userEvent.setup();
    recordNegotiatedHostManifest(HOST_ID, {
      "chat.search": { major: 1, minor: 1 },
    });
    const reply = messageMatch(BOT_ID, "reply", "the release shipped").best;
    const typed = {
      ...messageMatch(BOT_ID, "user", "did the release go out").best,
      messageId: `${BOT_ID}-typed`,
    };
    searchHandler = (params) => {
      const match = messageMatch(BOT_ID, "reply", "the release shipped");
      return answer([
        {
          ...match,
          matchCount: 2,
          messages: params.scope.kind === "chat" ? [reply, typed] : [],
        },
      ]);
    };
    renderPanel();
    await user.type(searchInput(), "release");
    await user.click(
      await screen.findByRole("button", { expanded: false, name: /2/ }),
    );
    const lines = await screen.findAllByRole("button", {
      name: /^(From the bot|You),/,
    });
    expect(lines.map((line) => line.textContent)).toEqual([
      expect.stringMatching(/^Bot/),
      expect.stringMatching(/^You/),
    ]);
    for (const line of lines) {
      expect(line.textContent).not.toContain("Needle helper");
    }

    await user.click(lines[0]);
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_ID, BOT_ID)
      ]?.target,
    ).toEqual({
      kind: "person-reply",
      messageId: `${BOT_ID}-message`,
      snippet: "the release shipped",
      at: 0,
    });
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

  it("asks a 1.0 host once, for the person's own words", async () => {
    const user = userEvent.setup();
    setMessageMatches([messageMatch(BOT_ID, "user", "the matching passage")]);
    renderPanel();
    await enterQuery(user, "passage");
    await screen.findByTestId("task-panel-bots-search-message");
    await answered(1);
    expect(
      requests.map(({ tiers, roleFilter }) => [tiers, roleFilter]),
    ).toEqual([[["user"], "any"]]);
  });

  it("asks a 1.1 host once, for the person's conversation, replies included", async () => {
    const user = userEvent.setup();
    recordNegotiatedHostManifest(HOST_ID, {
      "chat.search": { major: 1, minor: 1 },
    });
    setMessageMatches([messageMatch(BOT_ID, "user", "the matching passage")]);
    renderPanel();
    await enterQuery(user, "passage");
    await screen.findByTestId("task-panel-bots-search-message");
    await answered(1);
    expect(
      requests.map(({ tiers, roleFilter }) => [tiers, roleFilter]),
    ).toEqual([[["user", "reply"], "person"]]);
  });

  it("offers Show more when the own-words page holds only hits the panel drops, and shows the next page's bot hit", async () => {
    const user = userEvent.setup();
    searchHandler = (params) =>
      params.messageCursor === null
        ? {
            ...answer([messageMatch(AGENT_ID, "user", "the worker passage")]),
            messageNextCursor: "page-2",
          }
        : answer([messageMatch(BOT_ID, "user", "the later passage")]);
    renderPanel();
    await enterQuery(user, "passage");
    await answered(1);
    expect(screen.queryByTestId("task-panel-bots-search-message")).toBeNull();
    await user.click(
      await screen.findByRole("button", { name: "Show more matches" }),
    );
    expect(
      (await screen.findByTestId("task-panel-bots-search-message")).textContent,
    ).toContain("the later passage");
    await answered(2);
    expect(requests.map(({ cursor }) => cursor)).toEqual([null, "page-2"]);
    expect(requests.every(({ tiers }) => tiers !== null)).toBe(true);
    expect(
      screen.queryByRole("button", { name: "Show more matches" }),
    ).toBeNull();
  });

  it("offers no Show more and says no messages match when the own-words answer is empty and exhausted", async () => {
    const user = userEvent.setup();
    renderPanel();
    await enterQuery(user, "absent");
    await screen.findByText("…and no messages match.");
    await answered(1);
    expect(
      screen.queryByRole("button", { name: "Show more matches" }),
    ).toBeNull();
    expect(requests).toHaveLength(1);
    expect(requests[0].tiers).not.toBeNull();
  });

  it("shows the error of a failed own-words request, with no all-text request", async () => {
    const user = userEvent.setup();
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
    await enterQuery(user, "failure");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Host unavailable",
    );
    await answered(1);
    expect(requests.every(({ tiers }) => tiers !== null)).toBe(true);
  });

  it("shows the message line of a bot's own-words hit", async () => {
    const user = userEvent.setup();
    setMessageMatches([messageMatch(BOT_ID, "user", "the matching passage")]);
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

  it("finds no worker by its title, though a bot and a thread by theirs", async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.type(searchInput(), "Omega");
    await screen.findByTestId("task-panel-bots-search-empty");
    expect(screen.queryByRole("button", { name: /Omega runner/ })).toBeNull();
    expect(screen.queryByRole("region", { name: "Results" })).toBeNull();

    await user.clear(searchInput());
    await user.type(searchInput(), "Needle");
    expect(resultNamed(/^Bot:\s*Needle helper$/)).toBeTruthy();
    await user.clear(searchInput());
    await user.type(searchInput(), "Zeta");
    expect(
      resultNamed(/^Thread of Needle helper:\s*Zeta review$/),
    ).toBeTruthy();
  });

  it("finds no worker and no unknown chat by a message", async () => {
    const user = userEvent.setup();
    setMessageMatches([
      messageMatch(AGENT_ID, "user", "the matching passage"),
      messageMatch(STRAY_ID, "user", "the matching passage"),
    ]);
    renderPanel();
    await enterQuery(user, "passage");
    await screen.findByText("…and no messages match.");
    expect(
      screen.queryByRole("region", { name: "Other chats in this task" }),
    ).toBeNull();
    expect(screen.queryByTestId("task-panel-bots-search-message")).toBeNull();
  });

  it("lands a reply hit on an archived thread under Other chats on its send, as an open one does", async () => {
    const user = userEvent.setup();
    recordNegotiatedHostManifest(HOST_ID, {
      "chat.search": { major: 1, minor: 1 },
    });
    const LONE = "task-search-lone-reply-thread";
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const { chats } = handle.store.getState();
    const lone = chatProjection(LONE, {
      title: "Lone reply thread",
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "thread",
      threadOf: BOT_ID,
      archivedAt: 9,
    });
    act(() => {
      handle.store.setState({
        chats: {
          byId: { ...chats.byId, [LONE]: lone },
          allIds: [...chats.allIds, LONE],
        },
      });
    });
    setMessageMatches([
      {
        ...messageMatch(LONE, "reply", "the release shipped"),
        title: lone.title,
      },
    ]);
    renderPanel();
    await user.type(searchInput(), "shipped");
    const region = await screen.findByRole("region", {
      name: "Other chats in this task",
    });
    await user.click(
      within(region).getByRole("button", { name: /Lone reply thread/ }),
    );
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_ID, LONE)
      ]?.target,
    ).toEqual({
      kind: "person-reply",
      messageId: `${LONE}-message`,
      snippet: "the release shipped",
      at: 0,
    });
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

  it("says no messages match when the answer holds only hits on chats the panel drops", async () => {
    const user = userEvent.setup();
    setMessageMatches([
      messageMatch(AGENT_ID, "assistant", "the matching passage"),
      messageMatch(STRAY_ID, "assistant", "the matching passage"),
    ]);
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
    setMessageMatches([
      messageMatch(FARAWAY_ID, "user", "the matching passage"),
    ]);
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
    expect(results.queryByRole("button", { name: /Worker/ })).toBeNull();
  });

  it("leads a thread result with the thread glyph", async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.type(searchInput(), "e");
    const results = within(
      await screen.findByRole("region", { name: "Results" }),
    );
    const thread = results.getByRole("button", {
      name: /^Thread of Needle helper:\s*Zeta review$/,
    });
    expect(thread.querySelector(".lucide-messages-square")).not.toBeNull();
    expect(thread.querySelector(".lucide-bot-message-square")).toBeNull();
  });

  describe("the other chats' region", () => {
    const LONE_BOT = "task-search-lone-bot";
    const LONE_THREAD = "task-search-lone-thread";
    const LONE_AGENT = "task-search-lone-agent";
    const ART_CHAT = "task-search-art-chat";
    const FAR_AGENT = "task-search-far-agent";

    /** An archived bot and thread, a worker, an artifact's chat, each hit by a message. */
    async function otherChatResults(): Promise<HTMLElement | null> {
      const user = userEvent.setup();
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
      const { chats } = handle.store.getState();
      const added = [
        chatProjection(LONE_BOT, {
          title: "Lone bot",
          userId: OWNER_ID,
          hostId: HOST_ID,
          chatKind: "bot",
          archivedAt: 9,
        }),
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
      setMessageMatches(added.map(hit));
      renderPanel();
      await user.type(searchInput(), "passage");
      await screen.findAllByTestId("task-panel-bots-search-message");
      return screen.queryByRole("region", {
        name: "Other chats in this task",
      });
    }

    function row(region: HTMLElement, title: string): HTMLElement {
      return within(region).getByRole("button", { name: new RegExp(title) });
    }

    it("lists an archived bot and an archived thread hit by a message, and only them", async () => {
      const region = await otherChatResults();
      if (region === null) throw new Error("the other chats are not listed");

      expect(
        within(region)
          .getAllByTestId("task-panel-bots-search-result")
          .map((result) => result.textContent),
      ).toEqual([
        expect.stringContaining("Lone bot"),
        expect.stringContaining("Lone thread"),
      ]);
      expect(screen.queryByRole("region", { name: "Results" })).toBeNull();
      expect(screen.queryByText(/Lone agent|Far agent/)).toBeNull();
      expect(screen.queryByText(/Artifact chat/)).toBeNull();
    });

    it("leads an archived thread with the thread mark", async () => {
      const region = await otherChatResults();
      if (region === null) throw new Error("the other chats are not listed");

      expect(
        row(region, "Lone thread").querySelector('[data-testid="thread-mark"]'),
      ).not.toBeNull();
    });

    it("opens an archived thread's message jump on the session host", async () => {
      const user = userEvent.setup();
      const region = await otherChatResults();
      if (region === null) throw new Error("the other chats are not listed");

      await user.click(row(region, "Lone thread"));

      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[
          chatTranscriptJumpKey(HOST_ID, LONE_THREAD)
        ]?.target,
      ).toEqual({ kind: "message", messageId: `${LONE_THREAD}-message` });
    });
  });

  it("clears the query on a sidebar reveal request so the bot's row is back", async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.type(searchInput(), "Needle");
    await screen.findByTestId("task-panel-bots-search-result");
    act(() => {
      useLeftPanelStore.getState().setActivePanelId(tabId, "bots");
      requestPanelChatReveal(tabId, BOT_ID, "threads");
    });
    expect(searchInput().value).toBe("Needle");
    act(() => {
      useLeftPanelStore.getState().setActivePanelId(tabId, "threads");
      requestPanelChatReveal(tabId, BOT_ID, "bots");
    });
    expect(searchInput().value).toBe("Needle");
    act(() => {
      useLeftPanelStore.getState().setActivePanelId(tabId, "bots");
      requestPanelChatReveal(tabId, BOT_ID, "bots");
    });
    expect(searchInput().value).toBe("");
    expect(screen.getByTestId("task-panel-bot-row").textContent).toContain(
      "Needle helper",
    );
  });

  it("reveals the task's own flat bot when a teammate's bot has the same id", () => {
    teammates = teammateTaskBots([teammateRow(BOT_ID, { chatKind: "bot" })], {
      statesKinds: true,
      artifactIds: [],
    });
    renderPanel();
    const own = screen.getByTestId("task-panel-bot-row");
    const teammate = screen.getByTestId("task-panel-teammate-bot-row");
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("the task is not open");
    act(() => revealChatInTaskPanel(handle, tabId, BOT_ID));
    expect(own.getAttribute("data-sidebar-reveal-highlighted")).toBe("true");
    expect(teammate.getAttribute("data-sidebar-reveal-highlighted")).toBeNull();
  });
});

describe("TaskPanelBotsTab search over hundreds of matches", () => {
  const TOTAL = 400;
  // A 240px window holds about six results; the list adds eight rows of
  // overscan on each side.
  const MOUNTED_BOUND = 30;

  beforeEach(() => {
    putConductorBots(TOTAL);
    taskPanelLayout.setViewport(240);
  });

  it("draws only the results in and near view, each saying its place in the whole group", async () => {
    const user = userEvent.setup();
    renderPanel();
    await enterQuery(user, "Conductor");

    const region = await screen.findByRole("region", { name: "Results" });
    expect(within(region).getByText(String(TOTAL))).toBeTruthy();
    const list = within(region).getByRole("list");
    const rows = mountedResults();
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.length).toBeLessThan(MOUNTED_BOUND);
    for (const row of rows) {
      expect(row.getAttribute("aria-setsize")).toBe(String(TOTAL));
      expect(row.closest("ul")).toBe(list);
    }
    // The window runs from #1; the list also keeps the last result mounted
    // as its tab-out edge.
    const window = positions().filter((place) => place !== TOTAL);
    expect(window).toEqual(
      Array.from({ length: window.length }, (_, index) => index + 1),
    );

    taskPanelLayout.scrollTo(30_000);
    const atEnd = positions();
    expect(atEnd).toContain(TOTAL);
    expect(atEnd).not.toContain(1);
    expect(atEnd.length).toBeLessThan(MOUNTED_BOUND);
    expect(atEnd).toEqual(
      Array.from(
        { length: atEnd.length },
        (_, index) => TOTAL - atEnd.length + index + 1,
      ),
    );
    for (const row of mountedResults()) {
      expect(row.getAttribute("aria-setsize")).toBe(String(TOTAL));
    }
  });

  it("does the same bounded work for every keystroke, in the one field", async () => {
    const user = userEvent.setup();
    renderPanel();
    const input = searchInput();
    await user.click(input);
    await user.keyboard("C");
    await screen.findByRole("region", { name: "Results" });
    // The search list's first render read every chat once.
    const afterFirstRender = classified.count;
    expect(afterFirstRender).toBeGreaterThan(0);

    for (const key of "onductor 0421") {
      await user.keyboard(key);
      expect(classified.count, `after ${key}`).toBe(afterFirstRender);
      expect(mountedResults().length).toBeLessThan(MOUNTED_BOUND);
      expect(searchInput()).toBe(input);
      expect(document.activeElement).toBe(input);
    }
    expect(input.value).toBe("Conductor 0421");
    expect(mountedResults().length).toBeGreaterThan(0);
  });

  it("reaches every result by Tab in order, past the first window, and walks back by Shift+Tab", async () => {
    const user = userEvent.setup();
    taskPanelLayout.setViewport(120);
    renderPanel();
    await enterQuery(user, "Conductor");
    await screen.findByRole("region", { name: "Results" });

    const stop = (): string => {
      const focused = document.activeElement;
      const result = focused?.closest(
        '[data-testid="task-panel-bots-search-result"]',
      );
      if (result !== null && result !== undefined) {
        return `result ${String(result.getAttribute("aria-posinset"))}`;
      }
      return focused?.textContent.trim() ?? "";
    };

    // The field's own clear button comes first; then the heading's link.
    let tabs = 0;
    while (!stop().startsWith("All tasks")) {
      await user.tab();
      tabs += 1;
      expect(tabs).toBeLessThan(5);
    }
    const forward: string[] = [];
    for (let n = 0; n < 24; n += 1) {
      await user.tab();
      forward.push(stop());
    }
    expect(forward).toEqual(
      Array.from({ length: 24 }, (_, index) => `result ${String(index + 1)}`),
    );

    const back: string[] = [];
    for (let n = 0; n < 5; n += 1) {
      await user.tab({ shift: true });
      back.push(stop());
    }
    expect(back).toEqual([
      "result 23",
      "result 22",
      "result 21",
      "result 20",
      "result 19",
    ]);
  });

  it("keeps a result's open matches mounted while scrolled far away, and open on return", async () => {
    const user = userEvent.setup();
    recordNegotiatedHostManifest(HOST_ID, {
      "chat.search": { major: 1, minor: 1 },
    });
    const botId = conductorId(2);
    const reply = messageMatch(botId, "reply", "the release shipped").best;
    const typedLine = {
      ...messageMatch(botId, "user", "did the release go out").best,
      messageId: `${botId}-typed`,
    };
    searchHandler = (params) =>
      answer([
        {
          ...messageMatch(botId, "reply", "the release shipped"),
          matchCount: 2,
          messages: params.scope.kind === "chat" ? [reply, typedLine] : [],
        },
      ]);
    renderPanel();
    await enterQuery(user, "Conductor");
    await user.click(
      await screen.findByRole("button", { expanded: false, name: /2/ }),
    );
    expect(
      await screen.findAllByRole("button", { name: /^(From the bot|You),/ }),
    ).toHaveLength(2);

    taskPanelLayout.scrollTo(30_000);
    expect(positions()).toContain(TOTAL);
    expect(positions()).not.toContain(1);
    // Its row is far above the window and stays mounted, open.
    expect(
      screen.getByRole("button", { expanded: true, name: /2/ }),
    ).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: /^(From the bot|You),/ }),
    ).toHaveLength(2);

    taskPanelLayout.scrollTo(0);
    expect(
      screen.getByRole("button", { expanded: true, name: /2/ }),
    ).toBeTruthy();
    expect(positions()).toContain(1);
  });

  it("opens a result chosen from deep in the list, and a reveal brings that bot's row back highlighted", async () => {
    const user = userEvent.setup();
    renderPanel();
    await enterQuery(user, "Conductor");
    await screen.findByRole("region", { name: "Results" });

    taskPanelLayout.scrollTo(300 * 44);
    const deep = mountedResults().find(
      (row) => Number(row.getAttribute("aria-posinset")) > 300,
    );
    if (deep === undefined) throw new Error("no result is mounted past #300");
    const number = /Conductor (\d{4})/.exec(deep.textContent)?.[1];
    if (number === undefined) throw new Error("the result has no number");
    const botId = `conductor-${number}`;
    await user.click(within(deep).getByRole("button"));
    const canvasStore = useEpicCanvasStore.getState();
    const canvas =
      canvasStore.canvasByTabId[canvasStore.resolveTabIdForEpic(EPIC_ID) ?? ""];
    expect(
      Object.values(canvas?.tilesByInstanceId ?? {}).some(
        (tile) => tile?.id === botId,
      ),
    ).toBe(true);

    // A reveal finds the normal list fresh, at its top, with the bot far below.
    taskPanelLayout.scrollTo(0);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("the task is not open");
    act(() => {
      useLeftPanelStore.getState().setActivePanelId(tabId, "bots");
      revealChatInTaskPanel(handle, tabId, botId);
    });
    expect(searchInput().value).toBe("");
    expect(screen.queryByTestId("task-panel-bots-search-results")).toBeNull();
    const rows = screen.getAllByTestId("task-panel-bot-row");
    expect(rows.length).toBeLessThan(TOTAL);
    const row = rows.find(
      (candidate) => candidate.getAttribute("data-chat-id") === botId,
    );
    if (row === undefined)
      throw new Error("the revealed bot's row is not mounted");
    expect(row.getAttribute("data-sidebar-reveal-highlighted")).toBe("true");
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
  function WorkingPanel(props: { readonly activeWorkers: number }): ReactNode {
    const bots = useOpenTaskBots(EPIC_ID);
    const working: TaskBotState = {
      activity: "working",
      needsYou: null,
      failed: false,
      ownFailed: false,
      activeWorkers: props.activeWorkers,
    };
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

  it.each([0, 2])(
    "with %s workers, says Working with no count and no button of its own",
    (activeWorkers) => {
      render(<WorkingPanel activeWorkers={activeWorkers} />, {
        wrapper: Providers,
      });
      const row = screen.getAllByTestId("task-panel-bot-row")[0];
      expect(within(row).getByTestId("bot-activity-word").textContent).toBe(
        "Working",
      );
      expect(row.textContent).not.toMatch(/worker/i);
      expect(
        within(row).queryByRole("button", { name: /workers|open bot/i }),
      ).toBeNull();
    },
  );
});
