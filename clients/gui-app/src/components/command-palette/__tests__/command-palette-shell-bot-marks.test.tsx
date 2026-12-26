/**
 * A "Bots" row carries its resolved bot mascot from the source's live
 * projection, and the palette draws it directly before the row's label with
 * no per-row store or registry subscription. A row with no `botMark` keeps
 * just its label, and a closed task emits no bot rows.
 */
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import {
  CommandPaletteShell,
  RootView,
  type PaletteRootListProps,
} from "@/components/command-palette/command-palette-shell";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  BOT_ID,
  expectSavedLook,
  markCounts,
  MARK_HOST_ID,
  NO_MARK,
  OWN_LOOK,
  warmMarkTask,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { botsSource } from "@/lib/commands/sources/bots.source";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import {
  __getOpenEpicRegistryForTests,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useCommandPaletteStore } from "@/stores/command-palette/command-palette-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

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
          botMark: { taskId: TASK_ID, chatId: BOT_ID, appearance: OWN_LOOK },
        },
        botRow("bot:plain", "Plain bot row"),
      ]}
      loading={false}
    />
  );
}

function LiveBotsRootList(props: PaletteRootListProps) {
  const items = botsSource.useItems(props.ctx);
  return <RootView {...props} items={items} loading={false} />;
}

function watchStore(handle: OpenEpicStoreHandle): {
  listeners: () => number;
} {
  const originalSubscribe = handle.store.subscribe.bind(handle.store);
  let listeners = 0;
  vi.spyOn(handle.store, "subscribe").mockImplementation((listener) => {
    listeners += 1;
    const stop = originalSubscribe(listener);
    return () => {
      listeners -= 1;
      stop();
    };
  });
  return { listeners: () => listeners };
}

function watchRegistry(): { listeners: () => number } {
  const registry = getOpenEpicRegistry();
  const originalSubscribe = registry.subscribe.bind(registry);
  let listeners = 0;
  vi.spyOn(registry, "subscribe").mockImplementation((listener) => {
    listeners += 1;
    const stop = originalSubscribe(listener);
    return () => {
      listeners -= 1;
      stop();
    };
  });
  return { listeners: () => listeners };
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
  vi.restoreAllMocks();
  coolAllEpics();
  resetStore();
});

function renderOpenPalette(
  paletteCtx: CommandContext,
  RootList: ComponentType<PaletteRootListProps>,
): { unmount: () => void } {
  const rendered = render(
    <TooltipProvider delayDuration={0}>
      <CommandPaletteShell ctx={paletteCtx} RootList={RootList} />
    </TooltipProvider>,
  );
  act(() => {
    useCommandPaletteStore.getState().setOpen(true);
  });
  return { unmount: rendered.unmount };
}

function rowOf(label: string): HTMLElement {
  const row = screen.getByText(label).closest('[role="option"]');
  if (!(row instanceof HTMLElement)) throw new Error(`no row for ${label}`);
  return row;
}

describe("a Bots row of the command palette", () => {
  it("leads its label with the bot's saved mascot directly and adds zero store or registry listeners", () => {
    const handle = warmMarkTask(TASK_ID, MARK_HOST_ID);
    const storeWatch = watchStore(handle);
    const registryWatch = watchRegistry();
    renderOpenPalette(ctx, BotsRootList);

    const row = rowOf("Release helper");
    expect(markCounts(row).mascots).toEqual([`bot-mascot-${BOT_ID}`]);
    expectSavedLook(row, "xs");
    const mascot = row.querySelector(`[data-testid="bot-mascot-${BOT_ID}"]`);
    expect(mascot?.nextElementSibling?.textContent).toBe("Release helper");
    expect(storeWatch.listeners()).toBe(0);
    expect(registryWatch.listeners()).toBe(0);
  });

  it("draws no mark for a row without botMark", () => {
    warmMarkTask(TASK_ID, MARK_HOST_ID);
    renderOpenPalette(ctx, BotsRootList);

    expect(markCounts(rowOf("Plain bot row"))).toEqual(NO_MARK);
  });

  it("renders 100 live botsSource rows with only the source's single store and registry listener", () => {
    const COUNT = 100;
    warmEpic(
      TASK_ID,
      Array.from({ length: COUNT }, (_, index) =>
        chatProjection(index === 0 ? BOT_ID : `bot-${index}`, {
          title: `Bot ${index}`,
          chatKind: "bot",
          hostId: MARK_HOST_ID,
          appearance: index === 0 ? OWN_LOOK : undefined,
        }),
      ),
    );
    const handle = __getOpenEpicRegistryForTests().peek(TASK_ID);
    if (handle === null) throw new Error(`${TASK_ID} is not warm`);
    const storeWatch = watchStore(handle);
    const registryWatch = watchRegistry();

    const { unmount } = renderOpenPalette(
      { ...ctx, activeEpicId: TASK_ID },
      LiveBotsRootList,
    );

    expect(markCounts(document.body).mascots).toHaveLength(COUNT);
    expectSavedLook(rowOf("Bot 0"), "xs");
    expect(storeWatch.listeners()).toBe(1);
    expect(registryWatch.listeners()).toBe(1);

    unmount();
    expect(storeWatch.listeners()).toBe(0);
    expect(registryWatch.listeners()).toBe(0);
  });

  it("emits no bot rows when activeEpicId names a closed task", () => {
    const registryWatch = watchRegistry();
    const { unmount } = renderOpenPalette(
      { ...ctx, activeEpicId: "task-closed" },
      LiveBotsRootList,
    );

    expect(screen.queryAllByRole("option")).toEqual([]);
    expect(markCounts(document.body)).toEqual(NO_MARK);
    expect(registryWatch.listeners()).toBe(1);

    unmount();
    expect(registryWatch.listeners()).toBe(0);
  });
});
