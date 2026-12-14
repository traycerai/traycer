/**
 * Every pane opener destination opens into the invoking pane: the ten
 * category pages, Worker office and Deleted artifacts (the grid's layout and
 * keyboard contract is `pane-opener-grid.test.tsx`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readSyncItems } from "@/lib/commands/__tests__/source-test-utils";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import {
  backButton,
  resetOpenerFixture,
  searchInput,
  spies,
  type OpenTileArgs,
} from "./pane-opener-test-fixture";

vi.mock("@/lib/commands/actions", async (importOriginal) => {
  const { spies } = await import("./pane-opener-test-fixture");
  return {
    ...(await importOriginal<typeof import("@/lib/commands/actions")>()),
    openTileIntoTargetGroup: (args: OpenTileArgs) =>
      spies.openTileIntoTargetGroup(args),
  };
});

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-1",
}));

vi.mock("@/hooks/epic/use-deleted-artifacts-available", async () => {
  const { spies } = await import("./pane-opener-test-fixture");
  return {
    useDeletedArtifactsAvailable: () => spies.deletedArtifactsAvailable,
  };
});

vi.mock("@/components/command-palette/command-palette-context", async () => {
  const { stubRouter } = await import("./pane-opener-test-fixture");
  return { useCommandPaletteRouter: () => stubRouter };
});

vi.mock("@/lib/commands/registry", async () => {
  const { openSource } = await vi.importActual<
    typeof import("@/lib/commands/sources/open.source")
  >("@/lib/commands/sources/open.source");
  const { stubOpenerRoot } = await import("./pane-opener-test-fixture");
  return {
    getOpenerItems: (ctx: CommandContext): ReadonlyArray<CommandItem> =>
      stubOpenerRoot(readSyncItems(openSource.getItems(ctx)), "stub"),
  };
});

import { PaneOpener } from "@/components/epic-canvas/canvas/pane-opener";
import { resetPaneOpenerFocusForTests } from "@/lib/canvas/focus-pane-opener";

afterEach(() => {
  cleanup();
  resetPaneOpenerFocusForTests();
  resetOpenerFixture();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("PaneOpener reachability", () => {
  beforeEach(() => {
    spies.deletedArtifactsAvailable = true;
  });

  function renderRoot(tabId: string, groupId: string) {
    return render(
      <PaneOpener epicId="epic-1" tabId={tabId} groupId={groupId} active />,
    );
  }

  it.each([
    ["Bots", "Alpha bot"],
    ["Threads", "Gamma thread"],
    ["Workers", "Delta worker"],
    ["Files", "Files leaf"],
    ["Diff", "Diff leaf"],
    ["Artifacts", "Artifacts leaf"],
    ["Terminals", "Terminals leaf"],
    ["Browser", "Browser leaf"],
    ["Text search", "Text search leaf"],
    ["Mobile simulators", "Mobile simulators leaf"],
  ])(
    "%s drills into its page and opens into the invoking pane",
    (title, leaf) => {
      renderRoot("tab-reach", "group-reach");

      fireEvent.click(screen.getByRole("option", { name: title }));

      expect(searchInput().getAttribute("placeholder")).toBe(title);
      expect(backButton()).not.toBeNull();
      fireEvent.click(screen.getByRole("option", { name: leaf }));
      expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
      expect(spies.openTileIntoTargetGroup).toHaveBeenCalledWith({
        tabId: "tab-reach",
        groupId: "group-reach",
      });
    },
  );

  it("Worker office opens the singleton office tile into the invoking pane", () => {
    renderRoot("tab-office", "group-office");

    fireEvent.click(screen.getByRole("option", { name: "Worker office" }));

    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
    const args: OpenTileArgs | undefined =
      spies.openTileIntoTargetGroup.mock.calls.at(0)?.[0];
    expect(args?.tabId).toBe("tab-office");
    expect(args?.groupId).toBe("group-office");
    expect(args?.dedupe).toBe(true);
    expect(args?.ref?.name).toBe("Worker office");
    expect(args?.ref?.epicId).toBe("epic-1");
  });

  it("Deleted artifacts opens the recovery tile on the task's host into the invoking pane", () => {
    renderRoot("tab-trash", "group-trash");

    fireEvent.click(screen.getByRole("option", { name: "Deleted artifacts" }));

    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(spies.openTileIntoTargetGroup).toHaveBeenCalledTimes(1);
    const args: OpenTileArgs | undefined =
      spies.openTileIntoTargetGroup.mock.calls.at(0)?.[0];
    expect(args?.tabId).toBe("tab-trash");
    expect(args?.groupId).toBe("group-trash");
    expect(args?.dedupe).toBe(true);
    expect(args?.ref?.name).toBe("Deleted artifacts");
    expect(args?.ref?.epicId).toBe("epic-1");
  });
});
