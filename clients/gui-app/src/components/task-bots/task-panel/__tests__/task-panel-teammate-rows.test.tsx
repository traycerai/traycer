import { moveRow } from "@/lib/chats/__tests__/moving-row-fixture";
/**
 * A teammate's bots and threads in the task panel: listed after the person's
 * own, marked as theirs in the side list's words, read-only, and opened the
 * way the side list opens them. The real Bots tab over a real open-epic store,
 * given the teammates by `TeammateTaskBotsContext`.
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
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { CourierThreadHeader } from "@/components/courier/courier-thread-header";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TooltipsSuppressedProvider } from "@/components/ui/tooltip-wrapper";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  __resetChatOpenExpectationsForTests,
  installChatOpenExpectation,
  markChatOpenExpectationChecked,
  readChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";
import {
  teammateTaskBots,
  teammateThreadsOfOwnBots,
} from "../teammate-task-chats";
import { TaskPanelDrawerContext } from "../task-panel-drawer-context";
import { useOpenTaskBots } from "../use-task-bots";
import {
  TeammateTaskBotsContext,
  TeammateThreadsOfOwnBotsContext,
} from "../use-teammate-task-bots";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

const opened = vi.hoisted(() => ({
  inBotsPane: [] as Array<{ epicId: string; ref: unknown }>,
  inBotsPaneOnLeft: [] as Array<{ epicId: string; ref: unknown }>,
  inSidePane: [] as Array<{ epicId: string; ref: unknown }>,
  poolRef: null as object | null,
  ownerAnswers: false,
  cloudRefFor: [] as Array<{ chatId: string; name: string }>,
  openLinks: [] as Array<{
    readonly url: string;
    readonly kind: string;
    readonly event: unknown;
  }>,
}));
const surfaceOwner = vi.hoisted(() => ({ value: null as string | null }));

vi.mock("@/lib/chats/chat-tile-surface-owner", async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import("@/lib/chats/chat-tile-surface-owner")
    >();
  return {
    ...original,
    readChatTileSurfaceOwner: (
      query: Parameters<typeof original.readChatTileSurfaceOwner>[0],
    ) => surfaceOwner.value ?? original.readChatTileSurfaceOwner(query),
  };
});

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink:
    () =>
    (url: string, kind: string, event: unknown): Promise<void> => {
      opened.openLinks.push({ url, kind, event });
      return Promise.resolve();
    },
}));

vi.mock("@/lib/bots-in-tasks/open-task-pane", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/bots-in-tasks/open-task-pane")
  >()),
  openInBotsPane: (epicId: string, ref: unknown) => {
    opened.inBotsPane.push({ epicId, ref });
  },
  openInBotsPaneOnLeft: (epicId: string, ref: unknown) => {
    opened.inBotsPaneOnLeft.push({ epicId, ref });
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
  cloudChatOpensLive: () => opened.ownerAnswers,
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
    stopWork: null,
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

function cloudRowForOwner(
  chatId: string,
  ownerUserId: string,
  extra: Partial<CloudChatSummaryV13>,
): CloudChatSummaryV13 {
  const row = cloudRow(chatId, extra);
  return { ...row, identity: { ...row.identity, ownerUserId } };
}

function placeOf(row: HTMLElement): HTMLElement {
  for (
    let parent = row.parentElement;
    parent !== null;
    parent = parent.parentElement
  ) {
    if (parent.classList.contains("ms-5.5")) return parent;
  }
  throw new Error("teammate thread has no placement wrapper");
}

const THEIR_BOT = cloudRow("their-bot", { chatKind: "bot" });
const THEIR_THREAD = cloudRow("their-thread", {
  chatKind: "thread",
  threadOf: "their-bot",
});

const OWN_BOT = chatProjection("my-bot", {
  title: "My bot",
  userId: ME,
  hostId: HOST,
  chatKind: "bot",
});

function warmTask(chats: Parameters<typeof warmEpic>[1]): void {
  warmEpic(EPIC_ID, chats);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  // The panel answers "nothing here" only once the task's snapshot has loaded.
  act(() => {
    handle.store.setState({ snapshotLoaded: true });
  });
}

function BotsTab(): ReactNode {
  const bots = useOpenTaskBots(EPIC_ID);
  return (
    <TaskPanelBotsTab
      epicId={EPIC_ID}
      tabId={TAB}
      sessionHostId={HOST}
      bots={bots}
      frontBotId={null}
    />
  );
}

function ThreadSurfaces(props: {
  readonly chatIds: ReadonlyArray<string>;
  readonly ownerUserIds: Readonly<Record<string, string>>;
}): ReactNode {
  const bots = useOpenTaskBots(EPIC_ID);
  return (
    <>
      <TaskPanelBotsTab
        epicId={EPIC_ID}
        tabId={TAB}
        sessionHostId={HOST}
        bots={bots}
        frontBotId={null}
      />
      {props.chatIds.map((chatId, index) => (
        <CourierThreadHeader
          key={chatId}
          taskId={EPIC_ID}
          chatId={chatId}
          sessionHostId={HOST}
          owner={{
            hostId: HOST,
            userId: Object.hasOwn(props.ownerUserIds, chatId)
              ? props.ownerUserIds[chatId]
              : null,
          }}
          instanceId={`thread-tile-${index}`}
          live
          sessionOwnerUserId={
            Object.hasOwn(props.ownerUserIds, chatId)
              ? props.ownerUserIds[chatId]
              : null
          }
          readSessionOwnerUserId={() =>
            Object.hasOwn(props.ownerUserIds, chatId)
              ? props.ownerUserIds[chatId]
              : null
          }
        />
      ))}
    </>
  );
}

/** The person's own bot as a team's computer records it. */
const RECORDED: ReadonlySet<string> = new Set([
  cloudChatRowKey({
    taskId: EPIC_ID,
    ownerUserId: "env_team",
    chatId: "my-bot",
  }),
]);

/** Whether the row's tooltips are off, as on a surface with no hover. */
let tooltipsSuppressed = false;

function renderTab(
  _tab: "bots",
  teammates: ReadonlyArray<CloudChatSummaryV13>,
): void {
  renderTabIn("bots", teammates, null);
}

/** `inDrawer` is the phone drawer's close action, which only the drawer gives. */
function renderTabIn(
  _tab: "bots",
  teammates: ReadonlyArray<CloudChatSummaryV13>,
  inDrawer: (() => void) | null,
): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <TooltipsSuppressedProvider value={tooltipsSuppressed}>
          <EpicSessionContext
            value={__getOpenEpicRegistryForTests().peek(EPIC_ID)}
          >
            <TeammateTaskBotsContext
              value={teammateTaskBots(teammates, RECORDED)}
            >
              <TeammateThreadsOfOwnBotsContext
                value={teammateThreadsOfOwnBots(teammates, RECORDED)}
              >
                <TaskPanelDrawerContext value={inDrawer}>
                  <BotsTab />
                </TaskPanelDrawerContext>
              </TeammateThreadsOfOwnBotsContext>
            </TeammateTaskBotsContext>
          </EpicSessionContext>
        </TooltipsSuppressedProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function addThreadProjection(chat: ChatProjection): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    handle.store.setState((state) => ({
      chats: {
        allIds: [...state.chats.allIds, chat.id],
        byId: { ...state.chats.byId, [chat.id]: chat },
      },
    }));
  });
}

function renderThreadSurfaces(
  chatIds: ReadonlyArray<string>,
  ownerUserIds: Readonly<Record<string, string>>,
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
          <TeammateTaskBotsContext value={teammateTaskBots([], new Set())}>
            <ThreadSurfaces chatIds={chatIds} ownerUserIds={ownerUserIds} />
          </TeammateTaskBotsContext>
        </EpicSessionContext>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

const LOCK_LINE = "Dana's bot · Read-only";

beforeEach(() => {
  surfaceOwner.value = null;
  taskPanelLayout.reset();
  tooltipsSuppressed = false;
  opened.inBotsPane = [];
  opened.inBotsPaneOnLeft = [];
  opened.inSidePane = [];
  opened.poolRef = null;
  opened.ownerAnswers = false;
  opened.cloudRefFor = [];
  opened.openLinks = [];
  useTaskPanelStore.setState({ threadFilterByTabId: {} });
  useThreadReadStore.setState({ viewerId: ME });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  __resetChatOpenExpectationsForTests();
  warmTask([OWN_BOT]);
});

afterEach(() => {
  cleanup();
  useThreadReadStore.setState({ viewerId: null });
  __resetChatOpenExpectationsForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  coolAllEpics();
  useLeftPanelStore
    .getState()
    .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.Unarchived);
});

describe("a teammate's bot in the Bots list", () => {
  it("is listed after the person's own, saying whose it is and that it is read-only", () => {
    renderTab("bots", [THEIR_BOT]);

    const own = screen.getByTestId("task-panel-bot-row");
    const theirs = screen.getByTestId("task-panel-teammate-bot-row");
    expect(
      own.compareDocumentPosition(theirs) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(theirs).getByText("Title of their-bot")).not.toBeNull();
    expect(within(theirs).getByText(LOCK_LINE)).not.toBeNull();
  });

  it("offers nothing to act on: no actions menu, no needs-you mark", () => {
    renderTab("bots", [THEIR_BOT]);

    const theirs = screen.getByTestId("task-panel-teammate-bot-row");

    expect(within(theirs).queryByLabelText(/^Bot actions for /)).toBeNull();
    expect(theirs.querySelector(".bg-warning")).toBeNull();
    expect(theirs.querySelector("button")).toBeNull();
  });

  it("is counted in the Bots heading, with the person's own", () => {
    renderTab("bots", [
      THEIR_BOT,
      cloudRow("their-bot-2", { chatKind: "bot" }),
    ]);

    const heading = screen.getByText("Bots").parentElement;
    expect(heading?.textContent).toContain("3");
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

  it("takes over a saved copy although a bot with nothing published opens without its owner", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(EPIC_ID, "Task");
    store.openTileInTab(
      tabId,
      makePublishedChatTileRef({
        taskId: EPIC_ID,
        chatId: "their-bot",
        ownerUserId: "dana-user",
        ownerHostId: "dana-host",
        name: "Their bot",
        hostId: HOST,
      }),
    );
    opened.poolRef = makeOpenableNodeRef({
      id: "their-bot",
      instanceId: "their-bot-tab",
      type: "chat",
      name: "Their bot",
      hostId: "dana-host",
    });
    renderTab("bots", [THEIR_BOT]);

    fireEvent.click(screen.getByTestId("task-panel-teammate-bot-row"));

    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    expect(Object.values(canvas?.tilesByInstanceId ?? {})).toMatchObject([
      { type: "chat", id: "their-bot", hostId: "dana-host" },
    ]);
  });

  it("changes nothing when no teammate's bot is given", () => {
    renderTab("bots", []);

    expect(screen.queryByTestId("task-panel-teammate-bot-row")).toBeNull();
    expect(screen.getAllByTestId("task-panel-bot-row")).toHaveLength(1);
  });

  it("lists a teammate's thread under their bot only under All threads, locked and read-only", () => {
    renderTab("bots", [THEIR_BOT, THEIR_THREAD]);

    expect(screen.queryByTestId("task-panel-teammate-thread-row")).toBeNull();

    act(() => {
      useTaskPanelStore.getState().setThreadFilter(TAB, "all");
    });

    const theirBot = screen.getByTestId("task-panel-teammate-bot-row");
    const theirThread = screen.getByTestId("task-panel-teammate-thread-row");
    expect(
      theirBot.compareDocumentPosition(theirThread) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      within(theirThread).getByText("Title of their-thread"),
    ).not.toBeNull();
    expect(
      within(theirThread).getByText("Dana's thread · Read-only"),
    ).not.toBeNull();
    expect(theirThread.querySelector("svg.lucide-lock")).not.toBeNull();

    fireEvent.contextMenu(theirThread);
    expect(screen.queryByTestId("epic-sidebar-more-their-thread")).toBeNull();
    expect(screen.queryAllByRole("menuitem")).toEqual([]);

    fireEvent.click(theirThread);
    expect(opened.inSidePane).toEqual([
      {
        epicId: EPIC_ID,
        ref: { kind: "published-copy", chatId: "their-thread" },
      },
    ]);
    expect(opened.inBotsPane).toEqual([]);
  });

  describe("on a team's computer", () => {
    const TEAM_BOT = cloudRowForOwner("team-bot", "env_team", {
      chatKind: "bot",
    });

    it("lists a colleague's bot, with no lock while that computer answers", () => {
      opened.ownerAnswers = true;
      renderTab("bots", [TEAM_BOT]);

      const row = screen.getByTestId("task-panel-teammate-bot-row");
      expect(within(row).getByText("Title of team-bot")).not.toBeNull();
      expect(within(row).getByText("Team computer")).not.toBeNull();
      expect(row.querySelector("svg.lucide-lock")).toBeNull();
      expect(screen.getByText("Bots").parentElement?.textContent).toContain(
        "2",
      );
    });

    it("shows Moving in place of Team computer on both rows", () => {
      opened.ownerAnswers = true;
      renderTab("bots", [
        TEAM_BOT,
        cloudRowForOwner("team-thread", "env_team", {
          chatKind: "thread",
          threadOf: "team-bot",
        }),
      ]);
      act(() => useTaskPanelStore.getState().setThreadFilter(TAB, "all"));
      for (const kind of ["bot", "thread"]) {
        const row = screen.getByTestId(`task-panel-teammate-${kind}-row`);
        expect(row.textContent).toContain("Team computer");
        moveRow(EPIC_ID, `team-${kind}`);
        expect.soft(row.textContent).toContain("Moving");
        expect.soft(row.textContent).not.toContain("Team computer");
      }
    });

    it("locks it, and names no other person, while that computer is out of reach", () => {
      renderTab("bots", [TEAM_BOT]);

      const row = screen.getByTestId("task-panel-teammate-bot-row");
      expect(
        within(row).getByText(
          "On the team's computer, not reachable from here. Opens read-only from the last published copy.",
        ),
      ).not.toBeNull();
      expect(row.querySelector("svg.lucide-lock")).not.toBeNull();
    });

    it("lists the person's own threads the records do not have under My threads too, and a colleague's thread of the person's bot under All threads", () => {
      const team = { isOwnedByViewer: true } as const;
      renderTab("bots", [
        TEAM_BOT,
        cloudRowForOwner("my-bot", "env_team", {
          ...team,
          chatKind: "bot",
          creatorUserId: ME,
        }),
        cloudRowForOwner("mine-on-theirs", "env_team", {
          chatKind: "thread",
          threadOf: "team-bot",
          ...team,
          creatorUserId: ME,
        }),
        cloudRowForOwner("theirs-on-mine", "env_team", {
          ...team,
          creatorUserId: "teammate",
          chatKind: "thread",
          threadOf: "my-bot",
        }),
        cloudRowForOwner("mine-on-mine", "env_team", {
          chatKind: "thread",
          threadOf: "my-bot",
          ...team,
          creatorUserId: ME,
          createdAt: 1,
        }),
      ]);
      const listed = (): Array<string | null> =>
        screen
          .queryAllByTestId("task-panel-teammate-thread-row")
          .map((row) => row.getAttribute("data-chat-id"));

      expect(listed()).toEqual(["mine-on-mine", "mine-on-theirs"]);

      act(() => {
        useTaskPanelStore.getState().setThreadFilter(TAB, "all");
      });

      expect(listed()).toEqual([
        "theirs-on-mine",
        "mine-on-mine",
        "mine-on-theirs",
      ]);
    });
  });

  it("nests shared thread ids inside each owner's bot block and draws rails past a branch", () => {
    const sharedRows = [
      cloudRowForOwner("same-bot", "owner-a", {
        chatKind: "bot",
        createdAt: 50,
      }),
      cloudRowForOwner("same-bot", "owner-b", {
        chatKind: "bot",
        createdAt: 50,
      }),
      cloudRowForOwner("same-source", "owner-a", {
        chatKind: "thread",
        threadOf: "same-bot",
        parentChatId: "same-bot",
        createdAt: 100,
      }),
      cloudRowForOwner("same-child", "owner-a", {
        chatKind: "thread",
        threadOf: "same-bot",
        parentChatId: "same-source",
        createdAt: 300,
      }),
      cloudRowForOwner("same-sibling", "owner-a", {
        chatKind: "thread",
        threadOf: "same-bot",
        parentChatId: "same-bot",
        createdAt: 200,
      }),
      cloudRowForOwner("same-source", "owner-b", {
        chatKind: "thread",
        threadOf: "same-bot",
        parentChatId: "same-bot",
        isArchived: true,
        createdAt: 100,
      }),
      cloudRowForOwner("same-child", "owner-b", {
        chatKind: "thread",
        threadOf: "same-bot",
        parentChatId: "same-source",
        createdAt: 300,
      }),
      cloudRowForOwner("same-sibling", "owner-b", {
        chatKind: "thread",
        threadOf: "same-bot",
        parentChatId: "same-bot",
        createdAt: 200,
      }),
    ];
    renderTab("bots", sharedRows);
    act(() => {
      useTaskPanelStore.getState().setThreadFilter(TAB, "all");
    });

    const rows = screen.getAllByRole("button", {
      name: /Title of same-(?:source|child|sibling)/,
    });
    const placements = rows.map((row) => {
      const key = row.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
      const place = placeOf(row);
      return [
        key,
        place.classList.contains("ps-(--thread-indent)"),
        place.querySelector('span[aria-hidden][class*="border-s"]') !== null,
      ];
    });
    expect(placements).toEqual([
      [
        `teammate-thread:cloud:${EPIC_ID}:owner-a:same-bot:same-source`,
        false,
        false,
      ],
      [
        `teammate-thread:cloud:${EPIC_ID}:owner-a:same-bot:same-child`,
        true,
        true,
      ],
      [
        `teammate-thread:cloud:${EPIC_ID}:owner-a:same-bot:same-sibling`,
        false,
        false,
      ],
      [
        `teammate-thread:cloud:${EPIC_ID}:owner-b:same-bot:same-child`,
        false,
        false,
      ],
      [
        `teammate-thread:cloud:${EPIC_ID}:owner-b:same-bot:same-sibling`,
        false,
        false,
      ],
    ]);
  });

  it("keeps flat rows in newest-first order when no teammate thread has an origin", () => {
    renderTab("bots", [
      THEIR_BOT,
      cloudRow("old-thread", {
        chatKind: "thread",
        threadOf: "their-bot",
        parentChatId: "their-bot",
        createdAt: 100,
      }),
      cloudRow("new-thread", {
        chatKind: "thread",
        threadOf: "their-bot",
        parentChatId: "their-bot",
        createdAt: 300,
      }),
      cloudRow("middle-thread", {
        chatKind: "thread",
        threadOf: "their-bot",
        parentChatId: "their-bot",
        createdAt: 200,
      }),
    ]);
    act(() => {
      useTaskPanelStore.getState().setThreadFilter(TAB, "all");
    });

    const rows = screen.getAllByRole("button", {
      name: /Title of (?:new|middle|old)-thread/,
    });
    expect(rows.map((row) => row.getAttribute("data-chat-id"))).toEqual([
      "new-thread",
      "middle-thread",
      "old-thread",
    ]);
    for (const [index, row] of rows.entries()) {
      const wrapper = placeOf(row);
      expect(wrapper.classList.contains("ps-(--thread-indent)")).toBe(false);
      expect(row.classList.contains("before:-top-0.75")).toBe(index === 0);
    }
  });

  it("nests teammate rows in drawer tree order and caps a four-thread chain", () => {
    renderTabIn(
      "bots",
      [
        THEIR_BOT,
        cloudRow("drawer-source", {
          chatKind: "thread",
          threadOf: "their-bot",
          parentChatId: "their-bot",
          createdAt: 100,
        }),
        cloudRow("drawer-child", {
          chatKind: "thread",
          threadOf: "their-bot",
          parentChatId: "drawer-source",
          createdAt: 200,
        }),
        cloudRow("drawer-grandchild", {
          chatKind: "thread",
          threadOf: "their-bot",
          parentChatId: "drawer-child",
          createdAt: 300,
        }),
        cloudRow("drawer-great-grandchild", {
          chatKind: "thread",
          threadOf: "their-bot",
          parentChatId: "drawer-grandchild",
          createdAt: 400,
        }),
        cloudRow("drawer-child-sibling", {
          chatKind: "thread",
          threadOf: "their-bot",
          parentChatId: "drawer-source",
          createdAt: 150,
        }),
        cloudRow("drawer-root-sibling", {
          chatKind: "thread",
          threadOf: "their-bot",
          parentChatId: "their-bot",
          createdAt: 50,
        }),
      ],
      () => undefined,
    );
    act(() => {
      useTaskPanelStore.getState().setThreadFilter(TAB, "all");
    });

    const rows = screen.getAllByRole("button", {
      name: /Title of drawer-/,
    });
    expect(rows.map((row) => row.getAttribute("data-chat-id"))).toEqual([
      "drawer-source",
      "drawer-child",
      "drawer-grandchild",
      "drawer-great-grandchild",
      "drawer-child-sibling",
      "drawer-root-sibling",
    ]);

    const indent = "calc(var(--spacing) * 6.75)";
    for (const [index, row] of rows.entries()) {
      const place = placeOf(row);
      expect(place.style.getPropertyValue("--thread-indent")).toBe(
        index === 0 || index === 5 ? "" : indent,
      );
    }
    const rails = rows.flatMap((row) =>
      Array.from(
        placeOf(row).querySelectorAll<HTMLElement>(
          'span[aria-hidden][class*="border-s"]',
        ),
      ),
    );
    expect(rails.length).toBeGreaterThan(0);
    expect(
      rails.every(
        (rail) =>
          rail.style.getPropertyValue("--thread-rail") ===
          "calc(var(--spacing) * 0)",
      ),
    ).toBe(true);
  });
});

describe("a teammate's chat its computer has not labelled yet, in the Bots list", () => {
  const UNLABELLED = cloudRow("their-unlabelled", {});
  const NOTICE =
    "This chat is Dana's and hasn't been updated to bots yet. Ask them to update Traycer on their computer and open this task there. Until then you can read it here.";

  it("shows the mark alone in the row on desktop, and says the notice once, as the tooltip on focus", async () => {
    renderTab("bots", [UNLABELLED]);

    const row = screen.getByTestId("task-panel-teammate-bot-row");

    expect(within(row).getByTestId("task-panel-not-updated").textContent).toBe(
      "Not updated yet",
    );
    expect(within(row).queryByText(NOTICE)).toBeNull();
    expect(within(row).queryByText(LOCK_LINE)).toBeNull();
    act(() => {
      row.focus();
    });
    expect((await screen.findByRole("tooltip")).textContent).toContain(NOTICE);
    expect(screen.getAllByText(NOTICE, { exact: false })).toHaveLength(1);
  });

  it("keeps the notice for a screen reader in the row where tooltips are off", () => {
    tooltipsSuppressed = true;
    renderTab("bots", [UNLABELLED]);

    const row = screen.getByTestId("task-panel-teammate-bot-row");

    expect(within(row).getByText(NOTICE).className).toContain("sr-only");
  });

  it("shows the notice in a tooltip when the row takes keyboard focus", async () => {
    renderTab("bots", [UNLABELLED]);

    act(() => {
      screen.getByTestId("task-panel-teammate-bot-row").focus();
    });

    expect((await screen.findByRole("tooltip")).textContent).toContain(NOTICE);
  });

  it("shows the whole notice under the mark in the phone drawer", () => {
    renderTabIn("bots", [UNLABELLED], () => undefined);

    const row = screen.getByTestId("task-panel-teammate-bot-row");

    expect(within(row).getByText("Not updated yet")).not.toBeNull();
    const notice = within(row).getByText(NOTICE);
    expect(notice.className).not.toContain("sr-only");
  });

  it("leaves a labelled bot's row with today's teammate line and no mark", () => {
    renderTab("bots", [THEIR_BOT]);

    const row = screen.getByTestId("task-panel-teammate-bot-row");

    expect(within(row).getByText(LOCK_LINE)).not.toBeNull();
    expect(within(row).queryByTestId("task-panel-not-updated")).toBeNull();
  });

  it("counts a teammate's unlabelled bot in the Bots heading when the person has none of their own", () => {
    coolAllEpics();
    warmTask([]);

    renderTab("bots", [UNLABELLED]);

    expect(screen.queryByTestId("task-panel-bot-row")).toBeNull();
    const heading = screen.getByText("Bots").parentElement;
    expect(heading?.textContent).toContain("1");
    expect(screen.getAllByTestId("task-panel-not-updated")).toHaveLength(1);
  });
});

describe("external thread titles and links", () => {
  it("keeps a same-host owner-tagged header visible for its checked expectation", () => {
    addThreadProjection(
      chatProjection("held-thread", {
        title: "Internal title",
        userId: ME,
        hostId: HOST,
        chatKind: "thread",
        threadOf: "my-bot",
        parentId: "my-bot",
        external: {
          provider: "slack",
          conversationId: "C444",
          title: "Held release thread",
          url: null,
        },
      }),
    );
    const address = {
      epicId: EPIC_ID,
      chatId: "held-thread",
      hostId: HOST,
    };
    const install = installChatOpenExpectation(
      address,
      { ownerUserId: ME, publicId: "public-thread-1" },
      "public-thread-1",
    );
    expect(install.kind).toBe("filed");
    const entry = readChatOpenExpectation(address);
    if (entry === null) throw new Error("thread expectation was not held");
    markChatOpenExpectationChecked(address, entry.token);
    const instanceId = "thread-tile-0";
    useEpicCanvasStore.getState().openEpicTabWithId(TAB, EPIC_ID, "Task");
    const tile = {
      ...makeOpenableNodeRef({
        id: address.chatId,
        instanceId,
        type: "chat",
        name: "Held release thread",
        hostId: HOST,
      }),
      ownerUserId: ME,
    };
    useEpicCanvasStore.getState().openTileInTab(TAB, tile);
    renderThreadSurfaces(["held-thread"], { "held-thread": ME });

    const header = screen.getByTestId("courier-thread-header");
    expect(within(header).getByRole("img", { name: "Slack" })).not.toBeNull();
    expect(within(header).getByText("Held release thread")).not.toBeNull();
  });

  it("does not open from a callback captured before its tagged tile is withheld by a fresh expectation", () => {
    addThreadProjection(
      chatProjection("freshly-held-thread", {
        title: "Freshly held thread",
        userId: ME,
        hostId: HOST,
        chatKind: "thread",
        threadOf: "my-bot",
        parentId: "my-bot",
      }),
    );
    renderThreadSurfaces(["freshly-held-thread"], {
      "freshly-held-thread": ME,
    });
    const button = within(
      screen.getByTestId("courier-thread-header"),
    ).getByRole("button", { name: "Open My bot" });
    const address = {
      epicId: EPIC_ID,
      chatId: "freshly-held-thread",
      hostId: HOST,
    };
    useEpicCanvasStore.getState().openEpicTabWithId(TAB, EPIC_ID, "Task");
    useEpicCanvasStore.getState().openTileInTab(TAB, {
      ...makeOpenableNodeRef({
        id: address.chatId,
        instanceId: "thread-tile-0",
        type: "chat",
        name: "Freshly held thread",
        hostId: HOST,
      }),
      ownerUserId: ME,
    });
    surfaceOwner.value = ME;

    act(() => {
      const install = installChatOpenExpectation(
        address,
        { ownerUserId: ME, publicId: "fresh-thread-1" },
        "fresh-thread-1",
      );
      expect(install.kind).toBe("filed");
      fireEvent.click(button);
    });

    expect(opened.inBotsPaneOnLeft).toEqual([]);
  });

  it("rejects a known parent owner mismatch, and keeps navigation to a parent on another host and legacy bare-id navigation", () => {
    addThreadProjection(
      chatProjection("other-host-parent", {
        title: "Other host parent",
        userId: ME,
        hostId: "host-b",
        chatKind: "bot",
      }),
    );
    addThreadProjection(
      chatProjection("other-owner-parent", {
        title: "Other owner parent",
        userId: "another-user",
        hostId: HOST,
        chatKind: "bot",
      }),
    );
    addThreadProjection(
      chatProjection("legacy-parent", {
        title: "Legacy parent",
        userId: null,
        hostId: null,
        chatKind: "bot",
      }),
    );
    addThreadProjection(
      chatProjection("other-host-parent-thread", {
        title: "Other host parent thread",
        userId: ME,
        hostId: HOST,
        chatKind: "thread",
        threadOf: "other-host-parent",
        parentId: "other-host-parent",
      }),
    );
    addThreadProjection(
      chatProjection("other-owner-parent-thread", {
        title: "Other owner parent thread",
        userId: ME,
        hostId: HOST,
        chatKind: "thread",
        threadOf: "other-owner-parent",
        parentId: "other-owner-parent",
      }),
    );
    addThreadProjection(
      chatProjection("legacy-parent-thread", {
        title: "Legacy parent thread",
        userId: ME,
        hostId: HOST,
        chatKind: "thread",
        threadOf: "legacy-parent",
        parentId: "legacy-parent",
      }),
    );
    renderThreadSurfaces(
      [
        "other-host-parent-thread",
        "other-owner-parent-thread",
        "legacy-parent-thread",
      ],
      {
        "other-host-parent-thread": ME,
        "other-owner-parent-thread": ME,
        "legacy-parent-thread": ME,
      },
    );

    const headers = screen.getAllByTestId("courier-thread-header");
    const headerOf = (title: string) => {
      const header = headers.find((item) => item.textContent.includes(title));
      if (header === undefined) throw new Error(`Missing header for ${title}`);
      return header;
    };
    const otherOwner = headerOf("Other owner parent thread");
    expect(
      within(otherOwner)
        .getByRole("button", { name: "Open Bot" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(otherOwner.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
    expect(opened.inBotsPaneOnLeft).toEqual([]);

    fireEvent.click(
      within(headerOf("Other host parent thread")).getByRole("button", {
        name: "Open Other host parent",
      }),
    );
    expect(opened.inBotsPaneOnLeft.map(({ ref }) => ref)).toMatchObject([
      { id: "other-host-parent", hostId: "host-b" },
    ]);
    opened.inBotsPaneOnLeft.length = 0;

    const legacyHeader = headers.find((item) =>
      item.textContent.includes("Legacy parent thread"),
    );
    if (legacyHeader === undefined)
      throw new Error("Missing legacy parent header");
    const legacyOpenButton = within(legacyHeader).getByRole("button", {
      name: "Open Legacy parent",
    });
    expect(legacyOpenButton.hasAttribute("disabled")).toBe(false);
    expect(
      within(legacyHeader).getByTestId("bot-mascot-legacy-parent"),
    ).not.toBeNull();
    fireEvent.click(legacyOpenButton);
    expect(opened.inBotsPaneOnLeft).toHaveLength(1);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    expect(opened.inBotsPaneOnLeft[0].ref).toMatchObject({
      id: "legacy-parent",
      type: "chat",
      hostId: handle.hostId,
    });
  });

  it("rechecks the current parent authority before navigating from a rendered header", () => {
    addThreadProjection(
      chatProjection("mutable-parent", {
        title: "Parent before navigation",
        userId: ME,
        hostId: HOST,
        chatKind: "bot",
      }),
    );
    addThreadProjection(
      chatProjection("mutable-parent-thread", {
        title: "Thread before navigation",
        userId: ME,
        hostId: HOST,
        chatKind: "thread",
        threadOf: "mutable-parent",
        parentId: "mutable-parent",
      }),
    );
    renderThreadSurfaces(["mutable-parent-thread"], {
      "mutable-parent-thread": ME,
    });
    const header = screen.getByTestId("courier-thread-header");
    const button = within(header).getByRole("button", {
      name: "Open Parent before navigation",
    });
    expect(button.hasAttribute("disabled")).toBe(false);

    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const parent = handle.store.getState().chats.byId["mutable-parent"];
    Object.assign(parent, { userId: "another-user" });
    fireEvent.click(button);

    expect(opened.inBotsPaneOnLeft).toEqual([]);
  });

  it("withholds an external permalink when the tile has no confirmed owner", () => {
    addThreadProjection(
      chatProjection("ownerless-external-thread", {
        title: "Ownerless local title",
        userId: ME,
        hostId: HOST,
        chatKind: "thread",
        threadOf: "my-bot",
        parentId: "my-bot",
        external: {
          provider: "slack",
          conversationId: "C555",
          title: "Unconfirmed vendor thread",
          url: "https://slack.com/archives/C555/p789",
        },
      }),
    );
    renderThreadSurfaces(["ownerless-external-thread"], {});

    const header = screen.getByTestId("courier-thread-header");
    expect(
      within(header).queryByRole("button", { name: "Open in Slack" }),
    ).toBeNull();
    expect(opened.openLinks).toEqual([]);
  });

  it("projects marks and titles into the list and header, opens the permalink, and leaves normal threads unchanged", () => {
    addThreadProjection(
      chatProjection("linked-thread", {
        title: "Internal linked title",
        userId: ME,
        hostId: HOST,
        chatKind: "thread",
        threadOf: "my-bot",
        parentId: "my-bot",
        external: {
          provider: "slack",
          conversationId: "C123",
          title: "Release discussion",
          url: "https://slack.com/archives/C123/p456",
        },
      }),
    );
    addThreadProjection(
      chatProjection("no-link-thread", {
        title: "Internal no-link title",
        userId: ME,
        hostId: HOST,
        chatKind: "thread",
        threadOf: "my-bot",
        parentId: "my-bot",
        external: {
          provider: "slack",
          conversationId: "C789",
          title: "Private discussion",
          url: null,
        },
      }),
    );
    addThreadProjection(
      chatProjection("normal-thread", {
        title: "Ordinary thread",
        userId: ME,
        hostId: HOST,
        chatKind: "thread",
        threadOf: "my-bot",
        parentId: "my-bot",
      }),
    );
    renderThreadSurfaces(["linked-thread", "no-link-thread", "normal-thread"], {
      "linked-thread": ME,
      "no-link-thread": ME,
      "normal-thread": ME,
    });
    act(() => {
      useTaskPanelStore.getState().setThreadFilter(TAB, "all");
    });

    const rows = screen.getAllByTestId("task-panel-thread-row");
    const linkedRow = rows.find((row) =>
      row.textContent.includes("Release discussion"),
    );
    if (linkedRow === undefined)
      throw new Error("Linked thread row was not rendered");
    expect(
      within(linkedRow).getByRole("img", { name: "Slack" }),
    ).not.toBeNull();
    const noLinkRow = rows.find((row) =>
      row.textContent.includes("Private discussion"),
    );
    if (noLinkRow === undefined)
      throw new Error("No-link thread row was not rendered");
    expect(
      within(noLinkRow).getByRole("img", { name: "Slack" }),
    ).not.toBeNull();

    const headers = screen.getAllByTestId("courier-thread-header");
    const linkedHeader = headers.find((header) =>
      header.textContent.includes("Release discussion"),
    );
    const noLinkHeader = headers.find((header) =>
      header.textContent.includes("Private discussion"),
    );
    const normalHeader = headers.find((header) =>
      header.textContent.includes("Ordinary thread"),
    );
    if (
      linkedHeader === undefined ||
      noLinkHeader === undefined ||
      normalHeader === undefined
    ) {
      throw new Error("A thread header was not rendered");
    }
    expect(
      within(linkedHeader).getByRole("img", { name: "Slack" }),
    ).not.toBeNull();
    expect(within(linkedHeader).getByText("Release discussion")).not.toBeNull();
    fireEvent.click(
      within(linkedHeader).getByRole("button", { name: "Open in Slack" }),
    );
    expect(opened.openLinks).toEqual([
      {
        url: "https://slack.com/archives/C123/p456",
        kind: "service",
        event: null,
      },
    ]);

    expect(
      within(noLinkHeader).getByRole("img", { name: "Slack" }),
    ).not.toBeNull();
    expect(within(noLinkHeader).getByText("Private discussion")).not.toBeNull();
    expect(
      within(noLinkHeader).queryByRole("button", { name: "Open in Slack" }),
    ).toBeNull();
    expect(within(normalHeader).getByText("Ordinary thread")).not.toBeNull();
    expect(
      within(normalHeader).queryByRole("img", { name: "Slack" }),
    ).toBeNull();
    expect(
      within(normalHeader).queryByRole("button", { name: "Open in Slack" }),
    ).toBeNull();
  });

  it("prefers a user-renamed thread title, falls back from a blank vendor title, and renders prototype-named providers", () => {
    addThreadProjection(
      chatProjection("renamed-thread", {
        title: "My renamed thread",
        isTitleEditedByUser: true,
        userId: ME,
        hostId: HOST,
        chatKind: "thread",
        threadOf: "my-bot",
        parentId: "my-bot",
        external: {
          provider: "slack",
          conversationId: "C111",
          title: "Vendor's old title",
          url: null,
        },
      }),
    );
    addThreadProjection(
      chatProjection("blank-vendor-title-thread", {
        title: "Keep the local title",
        userId: ME,
        hostId: HOST,
        chatKind: "thread",
        threadOf: "my-bot",
        parentId: "my-bot",
        external: {
          provider: "constructor",
          conversationId: "C222",
          title: " \t ",
          url: null,
        },
      }),
    );
    renderThreadSurfaces(["renamed-thread", "blank-vendor-title-thread"], {
      "renamed-thread": ME,
      "blank-vendor-title-thread": ME,
    });
    act(() => {
      useTaskPanelStore.getState().setThreadFilter(TAB, "all");
    });

    const rows = screen.getAllByTestId("task-panel-thread-row");
    const renamedRow = rows.find((row) =>
      row.textContent.includes("My renamed thread"),
    );
    const blankTitleRow = rows.find((row) =>
      row.textContent.includes("Keep the local title"),
    );
    if (renamedRow === undefined || blankTitleRow === undefined) {
      throw new Error("An external thread row was not rendered");
    }
    expect(within(renamedRow).queryByText("Vendor's old title")).toBeNull();
    expect(
      within(blankTitleRow).getByRole("img", { name: "constructor" }),
    ).not.toBeNull();

    const headers = screen.getAllByTestId("courier-thread-header");
    const renamedHeader = headers.find((header) =>
      header.textContent.includes("My renamed thread"),
    );
    const blankTitleHeader = headers.find((header) =>
      header.textContent.includes("Keep the local title"),
    );
    if (renamedHeader === undefined || blankTitleHeader === undefined) {
      throw new Error("An external thread header was not rendered");
    }
    expect(within(renamedHeader).getByText("My renamed thread")).not.toBeNull();
    expect(within(renamedHeader).queryByText("Vendor's old title")).toBeNull();
    expect(
      within(blankTitleHeader).getByRole("img", { name: "constructor" }),
    ).not.toBeNull();
    expect(
      within(blankTitleHeader).getByText("Keep the local title"),
    ).not.toBeNull();
  });

  it("does not expose a colliding other-host thread's external link in a tile pinned to this host", () => {
    addThreadProjection(
      chatProjection("other-host-bot", {
        title: "Other host bot",
        userId: "other-user",
        hostId: "host-b",
        chatKind: "bot",
      }),
    );
    addThreadProjection(
      chatProjection("pinned-collision", {
        title: "Other host thread",
        userId: "other-user",
        hostId: "host-b",
        chatKind: "thread",
        threadOf: "other-host-bot",
        parentId: "other-host-bot",
        external: {
          provider: "slack",
          conversationId: "C333",
          title: "Other host vendor title",
          url: "https://slack.com/archives/C333/p456",
        },
      }),
    );
    renderThreadSurfaces(["pinned-collision"], {
      "pinned-collision": "other-user",
    });

    const pinnedHeader = screen.queryByTestId("courier-thread-header");
    expect(
      pinnedHeader === null ||
        within(pinnedHeader).queryByRole("button", {
          name: "Open in Slack",
        }) === null,
    ).toBe(true);
    expect(
      pinnedHeader === null ||
        within(pinnedHeader).queryByRole("img", { name: "Slack" }) === null,
    ).toBe(true);
    expect(opened.openLinks).toEqual([]);
  });
});
