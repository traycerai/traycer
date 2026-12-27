/**
 * What a nested agent row of the Activity view draws beside its status glyph:
 * the mark its chat wears in the open task, and for a prompt row with no agent
 * to open the mark its notification's chat or sender gives it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { StripAgent } from "../strip-task-agents";
import type { StripGroupRow, StripTaskGroup } from "../strip-task-group";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import { StripAgentRow } from "../strip-agent-row";
import { chatProjection, coolAllEpics, warmEpic } from "./warm-epic-fixture";

const openTile = vi.hoisted(() => vi.fn());

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile }),
}));
vi.mock("../use-needs-you-activation", () => ({
  useNeedsYouActivation: () => vi.fn(),
}));
vi.mock("../strip-agent-on-screen", () => ({
  useAgentOnScreen: () => null,
}));
vi.mock("@/components/epic-canvas/sidebar/use-chat-row-open-ref", () => ({
  useChatRowOpenRef:
    (args: { readonly nodeId: string; readonly nodeName: string }) => () => ({
      node: { type: "chat", id: args.nodeId, name: args.nodeName },
      chatOwnerUserId: null,
    }),
}));

import { StripAgentGroup } from "../strip-agent-group";
import { NO_DRAWN_FAILURES } from "../task-failures";

const EPIC_ID = "epic-strip-marks";
const OWNER = "owner-1";

afterEach(() => {
  cleanup();
  coolAllEpics();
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
