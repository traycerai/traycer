import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import {
  bot,
  botRowIds,
  botsListState,
  cleanupBotsListAfterEach,
  mountBotsList,
  resetBotsListBeforeEach,
  thread,
  worker,
} from "./task-panel-bots-list-test-fixture";

/**
 * A worker row's "…" and right-click menu in the Bots panel, over the real
 * panel and a seeded task.
 */
vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);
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
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: () => undefined }),
}));

const SEED = [
  bot("botA", 900),
  thread("th1", "botA", 760),
  worker("w1", "botA", 800),
  worker("w2", "th1", 750),
];

beforeEach(resetBotsListBeforeEach);
afterEach(cleanupBotsListAfterEach);

function setShowWorkers(on: boolean): void {
  act(() => {
    useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, on);
  });
}

/** The rows' "…" buttons, by the name each is announced with. */
function menuNames(): string[] {
  return [...document.querySelectorAll("[data-row-menu-trigger]")].map(
    (trigger) => trigger.getAttribute("aria-label") ?? "",
  );
}

describe("the Bots list with Show workers off", () => {
  it("draws no worker row and no worker menu, also after Show workers was on", () => {
    mountBotsList(SEED);
    const botsBefore = botRowIds();
    const menusBefore = menuNames();

    expect(botsBefore).toEqual(["botA"]);
    expect(menusBefore.filter((name) => name.includes("Worker"))).toEqual([]);
    expect(screen.queryByTestId("task-panel-worker-row")).toBeNull();

    setShowWorkers(true);
    expect(screen.getAllByTestId("task-panel-worker-row")).not.toHaveLength(0);
    setShowWorkers(false);

    expect(screen.queryByTestId("task-panel-worker-row")).toBeNull();
    expect(botRowIds()).toEqual(botsBefore);
    expect(menuNames()).toEqual(menusBefore);
  });
});
