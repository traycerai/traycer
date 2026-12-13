/**
 * A "Bots" row names its bot's chat, and the palette draws the bot's mascot
 * (in its saved look) directly before the row's label while the task is open
 * in this window, and draws nothing while it is closed. A row with no chat
 * keeps just its label.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import {
  CommandPaletteShell,
  RootView,
  type PaletteRootListProps,
} from "@/components/command-palette/command-palette-shell";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  BOT_ID,
  expectSavedLook,
  markCounts,
  MARK_HOST_ID,
  NO_MARK,
  warmMarkTask,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import { useCommandPaletteStore } from "@/stores/command-palette/command-palette-store";

const TASK_ID = "task-palette-bot-marks";

const ctx: CommandContext = {
  pathname: "/",
  router: {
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
  },
  activeTabId: null,
  activeEpicId: null,
  focusedComposerKind: null,
  targetGroupId: null,
};

function botRow(id: string, label: string): CommandItem {
  return {
    id,
    label,
    description: null,
    keywords: [],
    group: "bots",
    scope: "bots",
    shortcut: null,
    actionId: null,
    run: () => undefined,
    subpage: null,
  };
}

function BotsRootList(props: PaletteRootListProps) {
  return (
    <RootView
      {...props}
      items={[
        {
          ...botRow(`bot:${TASK_ID}:${BOT_ID}`, "Release helper"),
          botChat: { taskId: TASK_ID, chatId: BOT_ID, hostId: MARK_HOST_ID },
        },
        botRow("bot:plain", "Plain bot row"),
      ]}
      loading={false}
    />
  );
}

function resetStore(): void {
  useCommandPaletteStore.setState({
    open: false,
    query: "",
    recentIds: [],
    pinnedIds: [],
  });
}

beforeEach(resetStore);

afterEach(() => {
  cleanup();
  coolAllEpics();
  resetStore();
});

function renderOpenPalette(): void {
  render(
    <TooltipProvider delayDuration={0}>
      <CommandPaletteShell ctx={ctx} RootList={BotsRootList} />
    </TooltipProvider>,
  );
  act(() => {
    useCommandPaletteStore.getState().setOpen(true);
  });
}

function rowOf(label: string): HTMLElement {
  const row = screen.getByText(label).closest('[role="option"]');
  if (!(row instanceof HTMLElement)) throw new Error(`no row for ${label}`);
  return row;
}

describe("a Bots row of the command palette", () => {
  it("leads its label with the bot's saved mascot while the task is open", () => {
    warmMarkTask(TASK_ID, MARK_HOST_ID);
    renderOpenPalette();

    const row = rowOf("Release helper");
    expect(markCounts(row).mascots).toEqual([`bot-mascot-${BOT_ID}`]);
    expectSavedLook(row, "xs");
    const mascot = row.querySelector(`[data-testid="bot-mascot-${BOT_ID}"]`);
    expect(mascot?.nextElementSibling?.textContent).toBe("Release helper");
  });

  it("draws no mark while the task is closed", () => {
    renderOpenPalette();

    const row = rowOf("Release helper");
    expect(markCounts(row)).toEqual(NO_MARK);
    expect(row.firstElementChild?.textContent).toBe("Release helper");
  });

  it("draws no mark for a row that names no chat", () => {
    warmMarkTask(TASK_ID, MARK_HOST_ID);
    renderOpenPalette();

    expect(markCounts(rowOf("Plain bot row"))).toEqual(NO_MARK);
  });
});
