import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { CommandItem } from "@/lib/commands/types";

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-1",
}));

vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => false,
}));

vi.mock("@/components/command-palette/command-palette-context", () => ({
  useCommandPaletteRouter: () => ({
    getPathname: () => "/",
    navigateHome: () => undefined,
    navigateSettings: () => undefined,
    navigateToEpic: () => undefined,
    navigateToEpicTab: () => undefined,
    navigateToEpicList: () => undefined,
    navigateSettingsSection: () => undefined,
    navigateToTabIntent: () => undefined,
    goBack: () => undefined,
    goForward: () => undefined,
    isHistoryNavAvailable: () => false,
    canGoBack: () => false,
    canGoForward: () => false,
  }),
}));

function leafItem(id: string, label: string): CommandItem {
  return {
    id,
    label,
    description: null,
    keywords: [label],
    group: "open",
    scope: "actions",
    shortcut: null,
    actionId: null,
    subpage: null,
    run: () => undefined,
  };
}

function workerRow(
  id: string,
  label: string,
  activity: "turn" | "background" | "idle",
): CommandItem {
  return {
    ...leafItem(`open:chats:${id}`, label),
    agentTreeRow: {
      nodeId: id,
      depth: 0,
      ancestorIds: [],
      hasChildren: false,
      activity,
    },
    openerChatRow: {
      kind: "worker",
      chatId: id,
      taskId: null,
      appearance: null,
      ownerLabel: null,
      archived: false,
      activity,
      parentBot: null,
    },
  };
}

// The sub-pages' own data hooks need a live task; the rows they return are the
// only thing this file stands in for. The real opener source supplies the root
// categories.
vi.mock("@/lib/commands/sources/open/agents-subpage", () => ({
  useBotsOpenerItems: (): ReadonlyArray<CommandItem> => [
    leafItem("open:chats:new", "New bot"),
  ],
  useThreadsOpenerItems: (): ReadonlyArray<CommandItem> => [],
  useAgentsOpenerItems: (): ReadonlyArray<CommandItem> => [
    workerRow("w-idle", "Idle worker", "idle"),
    workerRow("w-turn", "Running worker", "turn"),
    workerRow("w-bg", "Background worker", "background"),
  ],
}));

import { PaneOpener } from "@/components/epic-canvas/canvas/pane-opener";

afterEach(() => {
  cleanup();
});

function renderOpener(): void {
  render(
    <PaneOpener
      epicId="epic-1"
      tabId="tab-workers"
      groupId="group-workers"
      active={false}
    />,
  );
}

describe("PaneOpener Workers wording", () => {
  it("names the conversation rows Bots, Threads, Workers and Worker office, never Agents", () => {
    renderOpener();

    for (const name of ["Bots", "Threads", "Workers", "Worker office"]) {
      expect(screen.getByRole("option", { name })).not.toBeNull();
    }
    expect(screen.queryByText("Agents")).toBeNull();
    expect(screen.queryByText("Agent office")).toBeNull();
  });

  it("drills into Workers with its own placeholder, no creation row, and status labels only for working rows", () => {
    renderOpener();

    fireEvent.click(screen.getByRole("option", { name: "Workers" }));

    expect(screen.getByPlaceholderText("Workers")).not.toBeNull();
    for (const name of [
      "Idle worker",
      "Running worker · Working",
      "Background worker · Working in background",
    ]) {
      expect(screen.getByRole("option", { name })).not.toBeNull();
    }
    expect(screen.getByRole("status", { name: "Working" })).not.toBeNull();
    expect(
      screen.getByRole("status", { name: "Working in background" }),
    ).not.toBeNull();
    expect(screen.getAllByRole("status")).toHaveLength(2);
    expect(screen.queryByText("New agent (messages)")).toBeNull();
    expect(screen.queryByText("New bot")).toBeNull();
  });

  it("offers New bot on the Bots page instead", () => {
    renderOpener();

    fireEvent.click(screen.getByRole("option", { name: "Bots" }));

    expect(screen.getByPlaceholderText("Bots")).not.toBeNull();
    expect(screen.getByRole("option", { name: "New bot" })).not.toBeNull();
  });
});
