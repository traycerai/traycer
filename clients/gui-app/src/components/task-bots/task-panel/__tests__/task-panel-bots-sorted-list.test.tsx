import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import { OrganizationBotOrderFixture } from "@/__tests__/organization-bot-order-fixtures";
import {
  EPIC_ID,
  TEAMMATE,
  archived,
  bot,
  botsListState,
  cleanupBotsListAfterEach,
  mountBotsList,
  resetBotsListBeforeEach,
  setShowArchived,
} from "@/components/task-bots/task-panel/__tests__/task-panel-bots-list-test-fixture";
import { teammateTaskBots } from "@/components/task-bots/task-panel/teammate-task-chats";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

function named(id: string, title: string) {
  return { ...bot(id, 1), title };
}

function teammate(chatId: string, title: string) {
  return {
    ...TEAMMATE,
    identity: { ...TEAMMATE.identity, chatId },
    title,
  };
}

/** The names the bot rows show, top to bottom. */
function botNames(): string[] {
  const names = ["Amy", "New bot", "Zed", "Abe", "Ted", "Cal", "Yara"];
  return screen
    .getAllByTestId(/^task-panel-(bot|teammate-bot|archived-bot)-row$/)
    .map(
      (row) =>
        names.find((name) => row.textContent.includes(name)) ?? row.textContent,
    );
}

beforeEach(() => {
  resetBotsListBeforeEach();
  act(() => {
    useLeftPanelStore
      .getState()
      .setBotsOrdering(EPIC_ID, { field: "name", direction: "asc" });
  });
});

afterEach(() => {
  cleanupBotsListAfterEach();
  useLeftPanelStore.getState().setBotsOrdering(EPIC_ID, null);
});

describe("a sorted task's bot groups", () => {
  it.each<{
    readonly served: string;
    readonly botOrders: OrganizationView["botOrders"];
    readonly live: string[];
  }>([
    {
      served: "no order served: own bots, then teammates'",
      botOrders: undefined,
      live: ["Amy", "New bot", "Zed", "Abe", "Ted"],
    },
    {
      served: "an order served: own and teammates' together",
      botOrders: [{ taskId: EPIC_ID, version: "1", entries: [] }],
      live: ["Abe", "Amy", "New bot", "Ted", "Zed"],
    },
  ])("sorts inside each group, archived apart ($served)", (input) => {
    botsListState.teammates = teammateTaskBots(
      [teammate("ted", "Ted"), teammate("abe", "Abe")],
      new Set(),
    );
    const mounted = mountBotsList([
      named("zed", "Zed"),
      named("amy", "Amy"),
      // Sorted by the name its row shows, not by its empty title.
      named("untitled", ""),
      archived(named("yara", "Yara")),
      archived(named("cal", "Cal")),
    ]);
    mounted.view.rerender(
      <OrganizationBotOrderFixture botOrders={input.botOrders}>
        {mounted.panelTree("visible")}
      </OrganizationBotOrderFixture>,
    );
    setShowArchived(true);

    expect(botNames()).toEqual([...input.live, "Cal", "Yara"]);
  });
});
