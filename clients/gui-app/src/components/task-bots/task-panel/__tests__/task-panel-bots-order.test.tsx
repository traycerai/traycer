import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import { OrganizationBotOrderFixture } from "@/__tests__/organization-bot-order-fixtures";
import {
  EPIC_ID,
  bot,
  botsListState,
  cleanupBotsListAfterEach,
  mountBotsList,
  resetBotsListBeforeEach,
  thread,
} from "@/components/task-bots/task-panel/__tests__/task-panel-bots-list-test-fixture";
import { teammateTaskBots } from "@/components/task-bots/task-panel/teammate-task-chats";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

const TEAM_ID = "team-bot";
const TEAMMATE: CloudChatSummaryV13 = {
  identity: { taskId: EPIC_ID, chatId: TEAM_ID, ownerUserId: "teammate" },
  ownerHostId: "teammate-host",
  createdAt: 2,
  visibility: "task",
  title: "Teammate bot",
  isTitleEditedByUser: false,
  parentChatId: null,
  isArchived: false,
  runSettingsSummary: null,
  metadataUpdatedAt: 2,
  headSha256: null,
  publishedAt: null,
  throughRecordSeq: null,
  isOwnedByViewer: false,
  chatKind: "bot",
};

function mountWithOrder(
  chats: ChatProjection[],
  botOrders: OrganizationView["botOrders"],
): void {
  botsListState.teammates = teammateTaskBots([TEAMMATE], { artifactIds: [] });
  const { view, panelTree } = mountBotsList(chats);
  view.rerender(
    <OrganizationBotOrderFixture botOrders={botOrders}>
      {panelTree("visible")}
    </OrganizationBotOrderFixture>,
  );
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
