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

function workerRow(
  id: string,
  label: string,
  activity: "turn" | "background" | "idle",
): CommandItem {
  return {
    id: `open:chats:${id}`,
    label,
    description: null,
    keywords: [label],
    group: "open",
    scope: "actions",
    shortcut: null,
    actionId: null,
    subpage: null,
    run: () => undefined,
    agentTreeRow: {
      nodeId: id,
      depth: 0,
      ancestorIds: [],
      hasChildren: false,
      activity,
    },
  };
}

// The Workers sub-page's own data hook needs a live task; the rows it returns
// are the only thing this file stands in for. The real opener source supplies
// the root categories.
vi.mock("@/lib/commands/sources/open/agents-subpage", () => ({
  useAgentsOpenerItems: (): ReadonlyArray<CommandItem> => [
    {
      id: "open:chats:new",
      label: "New agent (messages)",
      description: null,
      keywords: ["new"],
      group: "open",
      scope: "actions",
      shortcut: null,
      actionId: null,
      subpage: null,
      run: () => undefined,
    },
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
  it("names the root rows Workers and Worker office, never Agents", () => {
    renderOpener();

    expect(screen.getByText("Workers")).not.toBeNull();
    expect(screen.getByText("Worker office")).not.toBeNull();
    expect(screen.queryByText("Agents")).toBeNull();
    expect(screen.queryByText("Agent office")).toBeNull();
  });

  it("drills into Workers with its own placeholder and worker status labels", () => {
    renderOpener();

    fireEvent.click(screen.getByText("Workers"));

    expect(screen.getByPlaceholderText("Workers")).not.toBeNull();
    expect(screen.getByRole("status", { name: "Worker idle" })).not.toBeNull();
    expect(
      screen.getByRole("status", { name: "Worker in progress" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("status", { name: "Worker working in background" }),
    ).not.toBeNull();
    expect(screen.getByText("New agent (messages)")).not.toBeNull();
    expect(screen.queryByRole("status", { name: /^Agent / })).toBeNull();
  });
});
