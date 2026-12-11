/**
 * A teammate's bots and threads in the task panel: listed after the person's
 * own, marked as theirs in the side list's words, read-only, and opened the
 * way the side list opens them. The real Bots and Threads tabs over a real
 * open-epic store, given the teammates by `TeammateTaskBotsContext`.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { chatTreeLayout } from "@/__tests__/chat-tree-virtual-layout";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { TaskPanelThreadsTab } from "../task-panel-threads-tab";
import { teammateTaskBots } from "../teammate-task-chats";
import { useOpenTaskBots } from "../use-task-bots";
import { TeammateTaskBotsContext } from "../use-teammate-task-bots";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (await import("@/__tests__/chat-tree-virtual-layout")).mockReactVirtual(
    importOriginal,
  ),
);

const opened = vi.hoisted(() => ({
  inBotsPane: [] as Array<{ epicId: string; ref: unknown }>,
  inSidePane: [] as Array<{ epicId: string; ref: unknown }>,
  poolRef: null as object | null,
  cloudRefFor: [] as Array<{ chatId: string; name: string }>,
}));

vi.mock("@/lib/bots-in-tasks/open-task-pane", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/bots-in-tasks/open-task-pane")
  >()),
  openInBotsPane: (epicId: string, ref: unknown) => {
    opened.inBotsPane.push({ epicId, ref });
  },
  openInSidePane: (epicId: string, ref: unknown) => {
    opened.inSidePane.push({ epicId, ref });
  },
}));

vi.mock(
  "@/lib/commands/sources/open/chats-subpage",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/lib/commands/sources/open/chats-subpage")
    >()),
    poolChatOpenerRef: () => opened.poolRef,
  }),
);

vi.mock("@/lib/chats/chat-open-tile-ref", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/chats/chat-open-tile-ref")>()),
  makeCloudChatOpenTileRef: (input: {
    readonly chat: CloudChatSummaryV13;
    readonly name: string;
  }) => {
    opened.cloudRefFor.push({
      chatId: input.chat.identity.chatId,
      name: input.name,
    });
    return { kind: "published-copy", chatId: input.chat.identity.chatId };
  },
}));

vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Dana",
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => ({
    getActiveHostId: () => "host-a",
    onChange: () => () => undefined,
  }),
}));
vi.mock("@/hooks/host/use-older-host-update", () => ({
  useOlderHostUpdate: () => ({
    update: () => undefined,
    pending: false,
    writable: true,
    remotePending: false,
    remoteRequired: false,
    remoteRequested: false,
    localStatus: null,
    failure: null,
  }),
}));
vi.mock("@/hooks/host/use-host-provisioning-progress", () => ({
  useHostProvisioningProgress: () => null,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/epics" } }),
}));

const EPIC_ID = "epic-teammate-rows";
const HOST = "host-a";
const ME = "me";
const TAB = "tab-1";

function cloudRow(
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

const THEIR_BOT = cloudRow("their-bot", { chatKind: "bot" });
const THEIR_THREAD = cloudRow("their-thread", {
  chatKind: "thread",
  threadOf: "their-bot",
});

function warmTask(): void {
  warmTaskWithChats([
    chatProjection("my-bot", {
      title: "My bot",
      userId: ME,
      hostId: HOST,
      chatKind: "bot",
    }),
  ]);
}

function warmTaskWithChats(chats: ReadonlyArray<ChatProjection>): void {
  warmEpic(EPIC_ID, chats);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  // The panel answers "nothing here" only once the task's snapshot has loaded.
  act(() => {
    handle.store.setState({ snapshotLoaded: true });
  });
}

function virtualTop(element: HTMLElement): number {
  const shell = element.closest<HTMLElement>("[data-index]");
  if (shell === null) throw new Error("row has no virtual position");
  return Number.parseFloat(shell.style.top);
}

function panelHeading(region: HTMLElement, label: string): HTMLElement {
  const heading = Array.from(
    region.querySelectorAll<HTMLElement>("[data-index]"),
  ).find((item) => item.querySelector("span.truncate")?.textContent === label);
  if (heading === undefined) throw new Error(`no ${label} heading`);
  return heading;
}

function Tabs(props: { readonly tab: "bots" | "threads" }): ReactNode {
  const bots = useOpenTaskBots(EPIC_ID);
  return props.tab === "bots" ? (
    <TaskPanelBotsTab
      epicId={EPIC_ID}
      tabId={TAB}
      sessionHostId={HOST}
      bots={bots}
      frontBotId={null}
    />
  ) : (
    <TaskPanelThreadsTab epicId={EPIC_ID} tabId={TAB} bots={bots} />
  );
}

function renderTab(
  tab: "bots" | "threads",
  teammates: ReadonlyArray<CloudChatSummaryV13>,
): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <EpicSessionContext
          value={__getOpenEpicRegistryForTests().peek(EPIC_ID)}
        >
          <TeammateTaskBotsContext value={teammateTaskBots(teammates)}>
            <Tabs tab={tab} />
          </TeammateTaskBotsContext>
        </EpicSessionContext>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

const LOCK_LINE =
  "On Dana's computer, not reachable from here. Opens read-only from the last published copy.";

beforeEach(() => {
  chatTreeLayout.reset();
  opened.inBotsPane = [];
  opened.inSidePane = [];
  opened.poolRef = null;
  opened.cloudRefFor = [];
  useTaskPanelStore.setState({ threadFilterByTabId: {} });
  warmTask();
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  useLeftPanelStore
    .getState()
    .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.Unarchived);
});

describe("a teammate's bot in the Bots list", () => {
  it("is listed after the person's own, with the side list's words for a chat on their computer", () => {
    renderTab("bots", [THEIR_BOT]);

    const own = screen.getByTestId("task-panel-bot-row");
    const theirs = screen.getByTestId("task-panel-teammate-bot-row");
    expect(
      own.compareDocumentPosition(theirs) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(theirs).getByText("Title of their-bot")).not.toBeNull();
    expect(within(theirs).getByText(LOCK_LINE)).not.toBeNull();
  });

  it("offers nothing to act on: no settings, no new thread, no needs-you mark", () => {
    renderTab("bots", [THEIR_BOT]);

    const theirs = screen.getByTestId("task-panel-teammate-bot-row");

    expect(within(theirs).queryByLabelText("Bot settings")).toBeNull();
    expect(within(theirs).queryByLabelText("New thread")).toBeNull();
    expect(theirs.querySelector(".bg-warning")).toBeNull();
    expect(theirs.querySelector("button")).toBeNull();
  });

  it("is not counted in the Bots heading, which counts the person's own", () => {
    renderTab("bots", [
      THEIR_BOT,
      cloudRow("their-bot-2", { chatKind: "bot" }),
    ]);

    const heading = screen.getByText("Bots").parentElement;
    expect(heading?.textContent).toContain("1");
    expect(heading?.textContent).not.toContain("3");
    expect(screen.getAllByTestId("task-panel-teammate-bot-row")).toHaveLength(
      2,
    );
  });

  it("opens in the bots pane with the ref the side list's decision gives", () => {
    renderTab("bots", [THEIR_BOT]);

    fireEvent.click(screen.getByTestId("task-panel-teammate-bot-row"));

    expect(opened.inBotsPane).toEqual([
      {
        epicId: EPIC_ID,
        ref: { kind: "published-copy", chatId: "their-bot" },
      },
    ]);
    expect(opened.inSidePane).toEqual([]);
    expect(opened.cloudRefFor).toEqual([
      { chatId: "their-bot", name: "Title of their-bot" },
    ]);
  });

  it("opens with the pool's ref when the pool serves it", () => {
    const poolRef: EpicCanvasTileRef = { kind: "pool-chat" } as never;
    opened.poolRef = poolRef;
    renderTab("bots", [THEIR_BOT]);

    fireEvent.click(screen.getByTestId("task-panel-teammate-bot-row"));

    expect(opened.inBotsPane).toEqual([{ epicId: EPIC_ID, ref: poolRef }]);
    expect(opened.cloudRefFor).toEqual([]);
  });

  it("changes nothing when no teammate's bot is given", () => {
    renderTab("bots", []);

    expect(screen.queryByTestId("task-panel-teammate-bot-row")).toBeNull();
    expect(screen.getAllByTestId("task-panel-bot-row")).toHaveLength(1);
  });

  it("puts teammate and archived rows right after the loaded empty Bots heading", () => {
    coolAllEpics();
    warmTaskWithChats([
      chatProjection("archived-bot", {
        title: "Archived bot",
        userId: ME,
        hostId: HOST,
        chatKind: "bot",
        archivedAt: 5,
      }),
    ]);
    useLeftPanelStore
      .getState()
      .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.All);
    renderTab("bots", [THEIR_BOT]);

    const body = screen.getByTestId("task-panel-bots");
    const botsHeading = panelHeading(body, "Bots");
    const teammate = screen.getByTestId("task-panel-teammate-bot-row");
    const archivedHeading = panelHeading(body, "Archived");

    expect(virtualTop(teammate) - virtualTop(botsHeading)).toBe(28);
    expect(virtualTop(archivedHeading) - virtualTop(teammate)).toBe(48);
  });
});

describe("a teammate's thread in the Threads list", () => {
  function chooseAllThreads(): void {
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "All threads" }));
    });
  }

  it("is under All threads, with its bot's title and its owner's words", () => {
    renderTab("threads", [THEIR_BOT, THEIR_THREAD]);
    chooseAllThreads();

    const row = screen.getByTestId("task-panel-teammate-thread-row");

    expect(within(row).getByText("Title of their-thread")).not.toBeNull();
    expect(within(row).getByText(LOCK_LINE)).not.toBeNull();
    expect(screen.getByText("Title of their-bot")).not.toBeNull();
  });

  it("is not under My threads, which says the person follows none", () => {
    renderTab("threads", [THEIR_BOT, THEIR_THREAD]);

    expect(screen.queryByTestId("task-panel-teammate-thread-row")).toBeNull();
    expect(
      screen.getByText(
        "You don't follow any threads in this task. All threads shows the rest.",
      ),
    ).not.toBeNull();
  });

  it("opens in the side pane with the ref the side list's decision gives", () => {
    renderTab("threads", [THEIR_BOT, THEIR_THREAD]);
    chooseAllThreads();

    fireEvent.click(screen.getByTestId("task-panel-teammate-thread-row"));

    expect(opened.inSidePane).toEqual([
      {
        epicId: EPIC_ID,
        ref: { kind: "published-copy", chatId: "their-thread" },
      },
    ]);
    expect(opened.inBotsPane).toEqual([]);
  });

  it("changes nothing when no teammate's thread is given", () => {
    renderTab("threads", [THEIR_BOT]);
    chooseAllThreads();

    expect(screen.queryByTestId("task-panel-teammate-thread-row")).toBeNull();
    expect(screen.getByText(/No threads yet/u)).not.toBeNull();
  });
});
