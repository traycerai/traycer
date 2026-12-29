import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { useAuthStore } from "@/stores/auth/auth-store";
import { queryClient } from "@/lib/query-client";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import { usePaneEmphasisStore } from "@/stores/epics/canvas/pane-emphasis-store";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
/**
 * What a nested agent row of the Activity view draws beside its status glyph:
 * the mark its chat wears in the open task, and for a prompt row with no agent
 * to open the mark its notification's chat or sender gives it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { StripAgent } from "../strip-task-agents";
import type { StripGroupRow, StripTaskGroup } from "../strip-task-group";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import { StripAgentRow } from "../strip-agent-row";
import {
  openInBotsPane,
  taskChatTileRef,
} from "@/lib/bots-in-tasks/open-task-pane";
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileReportingPlacement,
} from "@/lib/canvas/tile-open/open-tile";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import { chatProjection, coolAllEpics, warmEpic } from "./warm-epic-fixture";

const openTile = vi.hoisted(() => vi.fn());
const poolOwnerState = vi.hoisted(() =>
  vi.fn<() => "legacy" | "ready">(() => "legacy"),
);

vi.mock("@/lib/chats/chat-owner-pool-state", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/chats/chat-owner-pool-state")
  >()),
  useChatOwnerPoolState: poolOwnerState,
}));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTileReportingPlacement: openTile }),
}));
vi.mock("../use-needs-you-activation", () => ({
  useNeedsYouActivation: () => vi.fn(),
}));
vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => ({ status: "reachable" }),
}));

import { StripAgentGroup } from "../strip-agent-group";
import { NO_DRAWN_FAILURES } from "../task-failures";

const EPIC_ID = "epic-strip-marks";
const OWNER = "owner-1";

afterEach(() => {
  cleanup();
  coolAllEpics();
  openTile.mockReset();
  openTile.mockReturnValue({ target: null, placement: { kind: "not-placed" } });
  poolOwnerState.mockReset();
  __resetTabNavigationControllerForTesting();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  queryClient.removeQueries({
    queryKey: cloudChatListQueryKey({
      hostId: "host-a",
      taskId: EPIC_ID,
      viewerUserId: OWNER,
    }),
  });
});

function agent(id: string, title: string): StripAgent {
  return {
    id,
    openId: id,
    title,
    titleKind: "agent",
    status: "turn",
    marks: { activity: "working", needsYou: null, failed: false },
    since: 0,
    unread: false,
  };
}

function groupOf(
  epicId: string,
  rows: ReadonlyArray<StripGroupRow>,
): StripTaskGroup {
  return {
    tabId: "tab-1",
    epicId,
    active: true,
    rows,
    more: 0,
    showAll: () => undefined,
    disclosure: null,
    undrawnNeedsYou: null,
    says: {
      needsYou: 0,
      needsYouSaid: false,
      failed: NO_DRAWN_FAILURES,
      working: false,
    },
  };
}

function plainRow(item: StripAgent): StripGroupRow {
  return { agent: item, notification: null, prompt: null };
}

function renderGroup(group: StripTaskGroup): void {
  render(<StripAgentGroup group={group} caption={null} />);
}

function chat(id: string, overrides: Parameters<typeof chatProjection>[1]) {
  return chatProjection(id, { title: id, userId: OWNER, ...overrides });
}

function warmKinds(): void {
  warmEpic(EPIC_ID, [
    chat("bot-a", { chatKind: "bot" }),
    chat("thread-a", { chatKind: "thread", threadOf: "bot-a" }),
    chat("worker-a", { chatKind: "agent", parentId: "bot-a" }),
  ]);
}

function expectMarkLeadsName(row: HTMLElement, mark: HTMLElement): void {
  const name = row.querySelector("span.truncate");
  expect(row.firstElementChild?.contains(mark)).toBe(true);
  expect(
    name === null
      ? null
      : mark.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
}

describe("an open task's nested agent row", () => {
  it.each([
    ["bot-a", "bot-mascot-bot-a"],
    ["thread-a", "thread-mark"],
    ["worker-a", "worker-mark"],
  ])("leads %s's name with its mark", (id, testId) => {
    warmKinds();
    renderGroup(groupOf(EPIC_ID, [plainRow(agent(id, id))]));

    const row = screen.getByTestId(`strip-agent-${id}`);
    expectMarkLeadsName(row, within(row).getByTestId(testId));
  });

  it("keeps a bot's mascot in the 14px slot", () => {
    warmKinds();
    renderGroup(groupOf(EPIC_ID, [plainRow(agent("bot-a", "bot-a"))]));

    const row = screen.getByTestId("strip-agent-bot-a");
    const mascot = within(row).getByTestId("bot-mascot-bot-a");
    expect(mascot.classList.contains("data-[size=xs]:size-3.5")).toBe(true);
    expect(
      mascot
        .querySelector('svg[data-slot="bot-mascot"]')
        ?.getAttribute("viewBox"),
    ).toBe("0 0 14 14");
  });

  it.each(["record falls silent", "cloud row supplies the ID"])(
    "highlights and reopens the existing public-ID tab when the %s",
    (source) => {
      const chatId = "bot-a";
      const publicId = "claimed-bot-a";
      const hostId = "host-a";
      warmEpic(EPIC_ID, [chat(chatId, { hostId })]);
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error("expected the open task");
      const viewerId =
        source === "cloud row supplies the ID"
          ? OWNER
          : (useAuthStore.getState().contextMetadata?.userId ?? "");
      if (source === "cloud row supplies the ID") {
        useAuthStore.setState({
          status: "signed-in",
          contextMetadata: { userId: OWNER, username: OWNER },
        });
        queryClient.setQueryData(
          cloudChatListQueryKey({
            hostId,
            taskId: EPIC_ID,
            viewerUserId: OWNER,
          }),
          {
            chats: [
              {
                ...cloudRowOwnedBy({
                  taskId: EPIC_ID,
                  chatId,
                  ownerUserId: OWNER,
                  isOwnedByViewer: true,
                  ownerHostId: hostId,
                }),
                publicId,
              },
            ],
          },
        );
      }
      const showRecord = (id: string | null): void => {
        handle.store.getState().applyChatRecordRefs(
          [
            {
              chatId,
              title: chatId,
              ownerUserId: OWNER,
              originHostId: hostId,
              pendingMove: false,
              runSettingsSummary: null,
              ownerEpoch: 0,
              publicId: id,
            },
          ],
          null,
          true,
          viewerId,
        );
      };
      showRecord(source === "record falls silent" ? publicId : null);

      const canvas = useEpicCanvasStore.getState();
      const tabId = canvas.openEpicTabWithId("tab-1", EPIC_ID, "Task");
      const item = {
        kind: "tab",
        id: tabId,
        ref: { kind: "epic", id: tabId },
      } as const;
      useTabsStore.setState({
        items: [item],
        activeItemId: item.id,
        stripOrder: [item.ref],
      });
      openInBotsPane(
        EPIC_ID,
        taskChatTileRef({
          taskId: EPIC_ID,
          chatId,
          name: chatId,
          ownerHostId: hostId,
          ownerUserId: OWNER,
          sessionHostId: hostId,
        }),
      );
      const readChatInstances = () =>
        Object.values(
          useEpicCanvasStore.getState().canvasByTabId[tabId]
            ?.tilesByInstanceId ?? {},
        ).flatMap((tile) => (tile?.type === "chat" ? [tile] : []));
      const [opened] = readChatInstances();
      expect(opened).toMatchObject({ id: chatId, publicId });
      openTile.mockImplementation((intent: TileOpenIntent) =>
        openTileReportingPlacement(intent, commitWithoutNavigation, {
          ...MANUAL_TILE_OPEN,
          provenance: "user",
        }),
      );
      renderGroup(groupOf(EPIC_ID, [plainRow(agent(chatId, chatId))]));

      act(() => showRecord(null));
      const record =
        handle.store.getState().chatRecordRefs.byKey[
          chatRecordKey(OWNER, hostId, chatId)
        ];
      expect(record.publicId).toBeNull();
      const row = screen.getByTestId(`strip-agent-${chatId}`);
      expect(row.getAttribute("aria-label")).toContain("on screen");
      fireEvent.click(row);
      expect(readChatInstances().map((ref) => ref.instanceId)).toEqual([
        opened.instanceId,
      ]);
      expect(row.getAttribute("aria-label")).toContain("on screen");
    },
  );

  it("labels and outlines the visible view when the first chat tab is hidden", () => {
    const chatId = "bot-two-views";
    const hostId = "host-a";
    const publicId = "claimed-bot";
    warmEpic(EPIC_ID, [chat(chatId, { hostId })]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("expected the warm task");
    handle.store.getState().applyChatRecordRefs(
      [
        {
          chatId,
          title: chatId,
          ownerUserId: OWNER,
          originHostId: hostId,
          pendingMove: false,
          runSettingsSummary: null,
          ownerEpoch: 0,
          publicId,
        },
      ],
      null,
      true,
      useAuthStore.getState().contextMetadata?.userId ?? "",
    );
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTabWithId("tab-1", EPIC_ID, "Task");
    const item = {
      kind: "tab",
      id: tabId,
      ref: { kind: "epic", id: tabId },
    } as const;
    useTabsStore.setState({
      items: [item],
      activeItemId: item.id,
      stripOrder: [item.ref],
    });
    const first = {
      type: "chat",
      id: chatId,
      instanceId: "earlier-view",
      name: chatId,
      hostId,
    } as const;
    store.openTileInTab(tabId, first);
    store.openTileInTab(tabId, {
      type: "spec",
      id: "bystander",
      instanceId: "inst-bystander",
      name: "Bystander",
      hostId,
    });
    const firstPane =
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.activePaneId;
    if (firstPane === undefined || firstPane === null)
      throw new Error("expected first pane");
    const secondPane = store.splitPaneEmptyRightInTab(tabId, firstPane);
    if (secondPane === null) throw new Error("expected second pane");
    const view = store.openTileInPane(
      tabId,
      secondPane,
      { ...first, publicId },
      {
        mode: "permanent",
        index: null,
      },
    );
    if (view.kind !== "created") throw new Error("expected a second chat view");
    store.setActiveTileTab(tabId, firstPane, "inst-bystander");

    renderGroup(groupOf(EPIC_ID, [plainRow(agent(chatId, chatId))]));

    const row = screen.getByTestId(`strip-agent-${chatId}`);
    expect(row.getAttribute("aria-label")).toContain("on screen");
    fireEvent.pointerEnter(row);
    expect(usePaneEmphasisStore.getState().outlinedInstanceId).toBe(
      view.instanceId,
    );
    act(() => store.setActiveTileTab(tabId, firstPane, first.instanceId));
    expect(usePaneEmphasisStore.getState().outlinedInstanceId).toBe(
      first.instanceId,
    );
    fireEvent.pointerLeave(row);
    expect(usePaneEmphasisStore.getState().outlinedInstanceId).toBeNull();
  });

  it("focuses the unchanged saved tab when its agent is clicked in an inactive task", async () => {
    poolOwnerState.mockReturnValue("ready");
    const chatId = "bot-a";
    const hostId = "host-a";
    const publicId = "claimed-bot-a";
    warmEpic(EPIC_ID, [chat(chatId, { hostId })]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("expected the warm task");

    const canvas = useEpicCanvasStore.getState();
    const tabId = canvas.openEpicTabWithId("tab-1", EPIC_ID, "Task");
    const saved = {
      type: "chat",
      id: chatId,
      instanceId: "saved-agent",
      name: "Bot",
      ownerUserId: OWNER,
      hostId,
    } as const;
    canvas.openTileInTab(tabId, saved);
    handle.store.getState().applyChatRecordRefs(
      [
        {
          chatId,
          title: chatId,
          ownerUserId: OWNER,
          originHostId: hostId,
          pendingMove: false,
          runSettingsSummary: null,
          ownerEpoch: 0,
          publicId,
        },
      ],
      null,
      true,
      useAuthStore.getState().contextMetadata?.userId ?? "",
    );
    const other = canvas.openEpicTabWithId("other-tab", "other-task", "Other");
    const items = [tabId, other].map(
      (id) =>
        ({
          kind: "tab",
          id,
          ref: { kind: "epic", id },
        }) as const,
    );
    useTabsStore.setState({
      items,
      activeItemId: other,
      stripOrder: items.map((item) => item.ref),
    });
    renderGroup({
      ...groupOf(EPIC_ID, [plainRow(agent(chatId, chatId))]),
      active: false,
    });

    expect(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        saved.instanceId
      ],
    ).toEqual(saved);
    fireEvent.click(screen.getByTestId(`strip-agent-${chatId}`));

    await waitFor(() => {
      const state = useEpicCanvasStore.getState();
      const tiles = Object.values(
        state.canvasByTabId[tabId]?.tilesByInstanceId ?? {},
      ).filter((tile) => tile?.type === "chat");
      expect(tiles).toEqual([saved]);
      expect(state.activeTabId).toBe(tabId);
    });
  });

  it("draws no extra mark for a chat the task does not place", () => {
    warmKinds();
    renderGroup(
      groupOf(EPIC_ID, [plainRow(agent("unplaced", "Unplaced agent"))]),
    );

    const row = screen.getByTestId("strip-agent-unplaced");
    expect(row.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
    expect(row.querySelector('[data-testid="thread-mark"]')).toBeNull();
    expect(row.querySelector('[data-testid="worker-mark"]')).toBeNull();
  });
});

describe("a waiting row with no filed request", () => {
  it("opens the worker it waits on, under the worker's name", () => {
    warmKinds();
    renderGroup(
      groupOf(EPIC_ID, [
        plainRow({
          ...agent("bot-a", "bot-a"),
          openId: "worker-a",
          status: "waiting",
        }),
      ]),
    );

    fireEvent.click(screen.getByTestId("strip-agent-bot-a"));

    expect(openTile.mock.calls).toMatchObject([
      [{ node: { id: "worker-a", name: "worker-a" } }, "user"],
    ]);
  });
});

function promptNotification(chatId: string): MergedNotificationRow {
  return {
    feedId: `host:approval-${chatId}`,
    source: "host",
    sourceId: `approval-${chatId}`,
    createdAt: 1_000,
    readAt: null,
    title: "Approval requested",
    body: "Waiting for approval",
    payload: {
      kind: "approval",
      epicId: EPIC_ID,
      chatId,
      approvalId: `approval-${chatId}`,
      sessionId: undefined,
      artifactId: undefined,
    },
    hostKind: "approval.requested",
    appLocalKind: null,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    sourceRef: `approval-${chatId}`,
    originHostId: null,
    category: "task",
  };
}

function promptRow(notification: MergedNotificationRow): StripGroupRow {
  return {
    agent: {
      id: notification.feedId,
      openId: notification.feedId,
      title: "Needs approval",
      titleKind: "agent",
      status: "waiting",
      marks: { activity: "idle", needsYou: "approval", failed: false },
      since: 0,
      unread: false,
    },
    notification,
    prompt: null,
  };
}

describe("a nested prompt row with no agent to open", () => {
  it("draws the mark the task's record gives the prompt's chat", () => {
    warmKinds();
    const notification = promptNotification("thread-a");
    renderGroup(groupOf(EPIC_ID, [promptRow(notification)]));

    const row = screen.getByTestId(`strip-agent-${notification.feedId}`);
    const mark = within(row).getByTestId("notification-chat-mark");
    expect(mark.getAttribute("data-chat-mark")).toBe("thread");
    expectMarkLeadsName(row, mark);
  });

  it("draws the sender's bot mascot for a task not open in this window", () => {
    const notification: MergedNotificationRow = {
      ...promptNotification("cold-bot"),
      chatSender: {
        chatKind: "bot",
        hostId: null,
        bot: { chatId: "cold-bot", title: "Cold bot", appearance: null },
      },
    };
    renderGroup(groupOf(EPIC_ID, [promptRow(notification)]));

    const row = screen.getByTestId(`strip-agent-${notification.feedId}`);
    expect(
      within(row).getByTestId("notification-chat-mark").dataset.chatMark,
    ).toBe("bot");
    const mascot = within(row).getByTestId("bot-mascot-cold-bot");
    expect(mascot.classList.contains("data-[size=xs]:size-3.5")).toBe(true);
    expect(
      mascot
        .querySelector('svg[data-slot="bot-mascot"]')
        ?.getAttribute("viewBox"),
    ).toBe("0 0 14 14");
  });

  it("draws no mark where neither the task nor a sender says what the chat is", () => {
    const notification = promptNotification("unknown-chat");
    renderGroup(groupOf(EPIC_ID, [promptRow(notification)]));

    const row = screen.getByTestId(`strip-agent-${notification.feedId}`);
    expect(within(row).queryByTestId("notification-chat-mark")).toBeNull();
  });
});

describe("StripAgentRow's lead mark", () => {
  it("starts with the name when none is given", () => {
    render(
      <StripAgentRow
        agent={agent("plain", "Plain")}
        onScreen={false}
        onClick={undefined}
        onHoverChange={undefined}
      />,
    );
    const row = screen.getByTestId("strip-agent-plain");
    expect(row.firstElementChild?.className).toContain("truncate");
  });

  it("draws the given mark ahead of the name", () => {
    render(
      <StripAgentRow
        agent={agent("lead", "Lead")}
        onScreen={false}
        onClick={undefined}
        onHoverChange={undefined}
        leadMark={<span data-testid="lead-mark" />}
      />,
    );
    const row = screen.getByTestId("strip-agent-lead");
    expect(row.firstElementChild).toBe(within(row).getByTestId("lead-mark"));
  });
});
