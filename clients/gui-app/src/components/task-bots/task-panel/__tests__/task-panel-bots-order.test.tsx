import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import { OrganizationBotOrderFixture } from "@/__tests__/organization-bot-order-fixtures";
import {
  EPIC_ID,
  TEAM_ID,
  TEAMMATE,
  bot,
  botRow,
  chatAhead,
  mountBotsBeforeList,
  botsListState,
  cleanupBotsListAfterEach,
  mountBotsList,
  resetBotsListBeforeEach,
  thread,
  type MountedPanel,
} from "@/components/task-bots/task-panel/__tests__/task-panel-bots-list-test-fixture";
import { teammateTaskBots } from "@/components/task-bots/task-panel/teammate-task-chats";
import {
  movedBotOrder,
  ownBotRankKey,
  teammateBotRankKey,
} from "@/lib/bots-in-tasks/bot-order";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

function mountWithOrder(
  chats: ChatProjection[],
  botOrders: OrganizationView["botOrders"],
): MountedPanel {
  botsListState.teammates = teammateTaskBots([TEAMMATE], new Set());
  const mounted = mountBotsList(chats);
  mounted.view.rerender(
    <OrganizationBotOrderFixture botOrders={botOrders}>
      {mounted.panelTree("visible")}
    </OrganizationBotOrderFixture>,
  );
  return mounted;
}

function rowOrder(): string[] {
  const list = screen.getByTestId("task-panel-bots");
  return [
    ...list.querySelectorAll<HTMLElement>(
      '[data-testid="task-panel-bot-row"], [data-testid="task-panel-teammate-bot-row"], [data-testid="task-panel-thread-row"]',
    ),
  ].map((row) => {
    if (row.getAttribute("data-testid") === "task-panel-bot-row")
      return `bot:${row.getAttribute("data-chat-id") ?? ""}`;
    if (row.getAttribute("data-testid") === "task-panel-thread-row")
      return `thread:${row.getAttribute("data-sidebar-node-id") ?? ""}`;
    const mascot = row.querySelector<HTMLElement>(
      '[data-testid^="bot-mascot-"]',
    );
    return `teammate:${mascot?.dataset.testid?.replace("bot-mascot-", "") ?? ""}`;
  });
}

function bots(
  created: ReadonlyArray<{ id: string; createdAt: number }>,
): ChatProjection[] {
  return created.map(({ id, createdAt }) => ({
    ...bot(id, createdAt),
    createdAt,
  }));
}

beforeEach(resetBotsListBeforeEach);
afterEach(cleanupBotsListAfterEach);

describe("task panel Bots order", () => {
  it.each([false, true])(
    "inserts a late bot without replacing its neighbours (saved first: %s)",
    (first) => {
      const remote = { originHostId: "other-host", origin: "foreign" } as const;
      const rows = [
        chatAhead("a", { createdAt: 1 }),
        chatAhead("b", { ...remote, createdAt: 2 }),
      ];
      const mounted = mountBotsBeforeList(rows, [
        ...rows,
        chatAhead("late", { ...remote, createdAt: 3 }),
      ]);
      mounted.view.rerender(
        <OrganizationBotOrderFixture
          botOrders={[
            {
              taskId: EPIC_ID,
              version: "1",
              entries: first ? ["me:late"] : [],
            },
          ]}
        >
          {mounted.panelTree("visible")}
        </OrganizationBotOrderFixture>,
      );
      const before = ["bot:a", "bot:b"];
      expect(rowOrder()).toEqual(before);
      const kept = botRow("b");
      mounted.answer();
      expect(rowOrder()).toEqual(
        first ? ["bot:late", ...before] : [...before, "bot:late"],
      );
      expect(botRow("b")).toBe(kept);
    },
  );

  it("interleaves own and teammate bots by creation time for a served empty order", () => {
    mountWithOrder(
      bots([
        { id: "own-first", createdAt: 1 },
        { id: "own-last", createdAt: 3 },
      ]),
      [{ taskId: EPIC_ID, version: "0", entries: [] }],
    );
    expect(rowOrder()).toEqual([
      "bot:own-first",
      "teammate:team-bot",
      "bot:own-last",
    ]);
  });

  it("places named rows first and keeps an own bot's thread directly below it", () => {
    const ownBots = bots([
      { id: "own-first", createdAt: 1 },
      { id: "own-last", createdAt: 3 },
    ]);
    mountWithOrder(
      [...ownBots, thread("thread-last", "own-last", 5)],
      [
        {
          taskId: EPIC_ID,
          version: "0",
          entries: ["t:team-bot", "me:own-last"],
        },
      ],
    );
    expect(rowOrder()).toEqual([
      "teammate:team-bot",
      "bot:own-last",
      "thread:thread-last",
      "bot:own-first",
    ]);
  });

  it("reloads a drop across a deep bot and teammate with the moved bot block intact", () => {
    const entries = [
      ownBotRankKey("moved-bot"),
      ownBotRankKey("deep-bot"),
      teammateBotRankKey(TEAM_ID),
    ];
    botsListState.origins = {
      "deep-child": "deep-root",
      "deep-grandchild": "deep-child",
    };

    const chats = [
      bot("deep-bot", 3),
      thread("deep-root", "deep-bot", 3),
      thread("deep-child", "deep-bot", 2),
      thread("deep-grandchild", "deep-bot", 1),
      bot("moved-bot", 2),
    ];
    const mounted = mountWithOrder(chats, [
      { taskId: EPIC_ID, version: "1", entries },
    ]);
    expect(rowOrder()).toEqual([
      "bot:moved-bot",
      "bot:deep-bot",
      "thread:deep-root",
      "thread:deep-child",
      "thread:deep-grandchild",
      "teammate:team-bot",
    ]);

    const afterDeepBot = movedBotOrder({
      entries,
      shown: entries,
      moved: ownBotRankKey("moved-bot"),
      before: teammateBotRankKey(TEAM_ID),
    });
    if (afterDeepBot === null)
      throw new Error("drop after deep bot did not change the order");
    const saved = movedBotOrder({
      entries: afterDeepBot,
      shown: afterDeepBot,
      moved: ownBotRankKey("moved-bot"),
      before: null,
    });
    if (saved === null)
      throw new Error("drop across teammate did not change the order");
    mounted.view.rerender(
      <OrganizationBotOrderFixture
        botOrders={[{ taskId: EPIC_ID, version: "2", entries: [...saved] }]}
      >
        {mounted.panelTree("visible")}
      </OrganizationBotOrderFixture>,
    );

    expect(rowOrder()).toEqual([
      "bot:deep-bot",
      "thread:deep-root",
      "thread:deep-child",
      "thread:deep-grandchild",
      "teammate:team-bot",
      "bot:moved-bot",
    ]);
  });

  it("keeps the current own-first list when only another task has an order", () => {
    mountWithOrder(
      bots([
        { id: "own-first", createdAt: 1 },
        { id: "own-last", createdAt: 3 },
      ]),
      [{ taskId: "other-task", version: "0", entries: [] }],
    );
    expect(rowOrder()).toEqual([
      "bot:own-first",
      "bot:own-last",
      "teammate:team-bot",
    ]);
  });
});
