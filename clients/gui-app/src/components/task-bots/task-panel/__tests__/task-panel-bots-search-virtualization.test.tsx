import {
  EPIC_ID,
  HOST_ID,
  OWNER_ID,
  BOT_ID,
  tabId,
  panel,
  messageMatch,
  searchInput,
  answer,
  enterQuery,
} from "./task-panel-bots-search-fixture";
import { SearchPanel } from "./task-panel-bots-search-harness";
import { act, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setWebApp } from "@/lib/mobile-app";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { chatRow } from "../../chat-rows";
import { revealChatInTaskPanel } from "../task-panel-reveal";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import type { ArchivedTaskBot, TaskThreadSummary } from "../task-bots-model";

const listBuild = vi.hoisted(() => ({
  threadSorts: 0,
  archivedDerivations: 0,
}));
vi.mock("../task-bots-model", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../task-bots-model")>();
  return {
    ...actual,
    archivedTaskBots: (
      ...args: Parameters<typeof actual.archivedTaskBots>
    ): ReadonlyArray<ArchivedTaskBot> => {
      listBuild.archivedDerivations += 1;
      return actual.archivedTaskBots(...args);
    },
  };
});
vi.mock("../task-thread-state", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../task-thread-state")>();
  return {
    ...actual,
    newestStartedFirst: (
      ...args: Parameters<typeof actual.newestStartedFirst>
    ): ReadonlyArray<TaskThreadSummary> => {
      listBuild.threadSorts += 1;
      return actual.newestStartedFirst(...args);
    },
  };
});

// Passthrough over the real classifier that counts the chats it reads.
const classified = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/lib/bots-in-tasks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/bots-in-tasks")>();
  return {
    ...actual,
    classifyTaskChat: (...args: Parameters<typeof actual.classifyTaskChat>) => {
      classified.count += 1;
      return actual.classifyTaskChat(...args);
    },
  };
});

beforeEach(() => {
  listBuild.threadSorts = 0;
  listBuild.archivedDerivations = 0;
  classified.count = 0;
});

function putBots(count: number): void {
  const bots = Array.from({ length: count }, (_, index) =>
    chatProjection(index === 0 ? BOT_ID : `${BOT_ID}-${String(index)}`, {
      title: index === 0 ? "Needle helper" : `Helper ${String(index)}`,
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "bot",
    }),
  );
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    handle.store.setState({
      chats: {
        allIds: bots.map((bot) => bot.id),
        byId: Object.fromEntries(bots.map((bot) => [bot.id, bot])),
      },
    });
  });
}

/** `count` bots titled "Conductor 0000", "Conductor 0001", … as the task's chats. */
function putConductorBots(count: number): void {
  const bots = Array.from({ length: count }, (_, index) =>
    chatProjection(conductorId(index), {
      title: `Conductor ${String(index).padStart(4, "0")}`,
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "bot",
    }),
  );
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    handle.store.setState({
      chats: {
        allIds: bots.map((bot) => bot.id),
        byId: Object.fromEntries(bots.map((bot) => [bot.id, bot])),
      },
    });
  });
}

function conductorId(index: number): string {
  return `conductor-${String(index).padStart(4, "0")}`;
}

/** The result rows the search list has mounted, in document order. */
function mountedResults(): HTMLElement[] {
  return screen.queryAllByTestId("task-panel-bots-search-result");
}

function positions(): number[] {
  return mountedResults().map((row) =>
    Number(row.getAttribute("aria-posinset")),
  );
}

function visibleBotIds(): string[] {
  return screen
    .queryAllByTestId("task-panel-bot-row")
    .map((row) => row.getAttribute("data-chat-id") ?? "");
}

describe("TaskPanelBotsTab task search", () => {
  it("skips building hidden rows during search and restores the built list when cleared", async () => {
    const user = userEvent.setup();
    putBots(180);
    taskPanelLayout.setViewport(240);
    render(<SearchPanel />);
    expect(screen.getByText("Bots", { exact: true })).toBeTruthy();
    const needleRow = screen
      .getAllByTestId("task-panel-bot-row")
      .find((row) => row.textContent.includes("Needle helper"));
    if (needleRow === undefined)
      throw new Error("the matching bot row is missing");
    expect(needleRow.textContent).toContain("Needle helper");
    const initialIds = visibleBotIds();
    expect(initialIds.length).toBeLessThan(180);
    expect(initialIds.length).toBeGreaterThan(1);
    expect(listBuild.archivedDerivations).toBe(0);
    act(() =>
      useLeftPanelStore
        .getState()
        .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.All),
    );
    expect(listBuild.archivedDerivations).toBeGreaterThan(0);

    taskPanelLayout.scrollTo(1_800);
    const scrolledIds = visibleBotIds();
    expect(scrolledIds).not.toContain(initialIds[1]);
    expect(scrolledIds.length).toBeGreaterThan(0);
    const listBuildsBeforeSearch = listBuild.threadSorts;
    const archivesBeforeSearch = listBuild.archivedDerivations;
    expect(listBuildsBeforeSearch).toBeGreaterThan(0);

    const input = searchInput();
    await user.type(input, "Needle");
    expect(await screen.findByText("Results", { exact: true })).toBeTruthy();
    expect(screen.queryByText("Bots", { exact: true })).toBeNull();
    expect(
      screen.getByTestId("task-panel-bots-search-result").textContent,
    ).toContain("Needle helper");
    expect(visibleBotIds()).toEqual([]);
    expect(listBuild.threadSorts).toBe(listBuildsBeforeSearch);
    expect(listBuild.archivedDerivations).toBe(archivesBeforeSearch);
    expect(screen.getByTestId("task-panel-bots-search-input")).toBe(input);

    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(await screen.findByText("Bots", { exact: true })).toBeTruthy();
    expect(visibleBotIds().length).toBeGreaterThan(0);
    // The task's chats did not change, so the list comes back as built.
    expect(listBuild.threadSorts).toBe(listBuildsBeforeSearch);
    expect(listBuild.archivedDerivations).toBe(archivesBeforeSearch);
    expect(screen.getByTestId("task-panel-bots-search-input")).toBe(input);
    expect(document.activeElement).toBe(input);
  });
});

describe("TaskPanelBotsTab search over hundreds of matches", () => {
  const TOTAL = 400;
  // A 240px window holds about six results; the list adds eight rows of
  // overscan on each side.
  const MOUNTED_BOUND = 30;

  beforeEach(() => {
    putConductorBots(TOTAL);
    taskPanelLayout.setViewport(240);
  });

  it.each([
    { web: false, spacers: 1 },
    { web: true, spacers: 0 },
  ])(
    "keeps room under the drawer's results for a browser keyboard unless the shell already does (website: $web)",
    async ({ web, spacers }) => {
      Object.defineProperty(document.documentElement, "clientHeight", {
        value: 800,
        configurable: true,
      });
      Object.defineProperty(window, "visualViewport", {
        value: Object.assign(new EventTarget(), {
          height: 500,
          offsetTop: 0,
          scale: 1,
        }),
        configurable: true,
      });
      setWebApp(web);
      try {
        const user = userEvent.setup();
        panel.inDrawer = true;
        const { container } = render(<SearchPanel />);
        await enterQuery(user, "Conductor");
        await screen.findByRole("region", { name: "Results" });

        expect(
          container.querySelectorAll('[style*="height: 300px"]'),
        ).toHaveLength(spacers);
      } finally {
        panel.inDrawer = false;
        setWebApp(false);
        Reflect.deleteProperty(document.documentElement, "clientHeight");
        Reflect.deleteProperty(window, "visualViewport");
      }
    },
  );

  it("draws only the results in and near view, each saying its place in the whole group", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    await enterQuery(user, "Conductor");

    const region = await screen.findByRole("region", { name: "Results" });
    expect(within(region).getByText(String(TOTAL))).toBeTruthy();
    const list = within(region).getByRole("list");
    const rows = mountedResults();
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.length).toBeLessThan(MOUNTED_BOUND);
    for (const row of rows) {
      expect(row.getAttribute("aria-setsize")).toBe(String(TOTAL));
      expect(row.closest("ul")).toBe(list);
    }
    // The window runs from #1; the list also keeps the last result mounted
    // as its tab-out edge.
    const window = positions().filter((place) => place !== TOTAL);
    expect(window).toEqual(
      Array.from({ length: window.length }, (_, index) => index + 1),
    );

    taskPanelLayout.scrollTo(30_000);
    const atEnd = positions();
    expect(atEnd).toContain(TOTAL);
    expect(atEnd).not.toContain(1);
    expect(atEnd.length).toBeLessThan(MOUNTED_BOUND);
    expect(atEnd).toEqual(
      Array.from(
        { length: atEnd.length },
        (_, index) => TOTAL - atEnd.length + index + 1,
      ),
    );
    for (const row of mountedResults()) {
      expect(row.getAttribute("aria-setsize")).toBe(String(TOTAL));
    }
  });

  it("does the same bounded work for every keystroke, in the one field", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    const input = searchInput();
    await user.click(input);
    await user.keyboard("C");
    await screen.findByRole("region", { name: "Results" });
    // The search list's first render read every chat once.
    const afterFirstRender = classified.count;
    expect(afterFirstRender).toBeGreaterThan(0);

    for (const key of "onductor 0421") {
      await user.keyboard(key);
      expect(classified.count, `after ${key}`).toBe(afterFirstRender);
      expect(mountedResults().length).toBeLessThan(MOUNTED_BOUND);
      expect(searchInput()).toBe(input);
      expect(document.activeElement).toBe(input);
    }
    expect(input.value).toBe("Conductor 0421");
    expect(mountedResults().length).toBeGreaterThan(0);
  });

  it("reaches every result by Tab in order, past the first window, and walks back by Shift+Tab", async () => {
    const user = userEvent.setup();
    taskPanelLayout.setViewport(120);
    render(<SearchPanel />);
    await enterQuery(user, "Conductor");
    await screen.findByRole("region", { name: "Results" });

    const stop = (): string => {
      const focused = document.activeElement;
      const result = focused?.closest(
        '[data-testid="task-panel-bots-search-result"]',
      );
      if (result !== null && result !== undefined) {
        return `result ${String(result.getAttribute("aria-posinset"))}`;
      }
      return focused?.textContent.trim() ?? "";
    };

    // The field's own clear button comes first; then the heading's link.
    let tabs = 0;
    while (!stop().startsWith("All tasks")) {
      await user.tab();
      tabs += 1;
      expect(tabs).toBeLessThan(5);
    }
    const forward: string[] = [];
    for (let n = 0; n < 24; n += 1) {
      await user.tab();
      forward.push(stop());
    }
    expect(forward).toEqual(
      Array.from({ length: 24 }, (_, index) => `result ${String(index + 1)}`),
    );

    const back: string[] = [];
    for (let n = 0; n < 5; n += 1) {
      await user.tab({ shift: true });
      back.push(stop());
    }
    expect(back).toEqual([
      "result 23",
      "result 22",
      "result 21",
      "result 20",
      "result 19",
    ]);
  });

  it("keeps a result's open matches mounted while scrolled far away, and open on return", async () => {
    const user = userEvent.setup();
    recordNegotiatedHostManifest(HOST_ID, {
      "chat.search": { major: 1, minor: 1 },
    });
    const botId = conductorId(2);
    const reply = messageMatch(botId, "reply", "the release shipped").best;
    const typedLine = {
      ...messageMatch(botId, "user", "did the release go out").best,
      messageId: `${botId}-typed`,
    };
    panel.searchHandler = (params) =>
      answer([
        {
          ...messageMatch(botId, "reply", "the release shipped"),
          matchCount: 2,
          messages: params.scope.kind === "chat" ? [reply, typedLine] : [],
        },
      ]);
    render(<SearchPanel />);
    await enterQuery(user, "Conductor");
    await user.click(
      await screen.findByRole("button", { expanded: false, name: /2/ }),
    );
    expect(
      await screen.findAllByRole("button", { name: /^(From the bot|You),/ }),
    ).toHaveLength(2);

    taskPanelLayout.scrollTo(30_000);
    expect(positions()).toContain(TOTAL);
    expect(positions()).not.toContain(1);
    // Its row is far above the window and stays mounted, open.
    expect(
      screen.getByRole("button", { expanded: true, name: /2/ }),
    ).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: /^(From the bot|You),/ }),
    ).toHaveLength(2);

    taskPanelLayout.scrollTo(0);
    expect(
      screen.getByRole("button", { expanded: true, name: /2/ }),
    ).toBeTruthy();
    expect(positions()).toContain(1);
  });

  it("opens a result chosen from deep in the list, and a reveal brings that bot's row back highlighted", async () => {
    const user = userEvent.setup();
    render(<SearchPanel />);
    await enterQuery(user, "Conductor");
    await screen.findByRole("region", { name: "Results" });

    taskPanelLayout.scrollTo(300 * 44);
    const deep = mountedResults().find(
      (row) => Number(row.getAttribute("aria-posinset")) > 300,
    );
    if (deep === undefined) throw new Error("no result is mounted past #300");
    const number = /Conductor (\d{4})/.exec(deep.textContent)?.[1];
    if (number === undefined) throw new Error("the result has no number");
    const botId = `conductor-${number}`;
    await user.click(within(deep).getByRole("button"));
    const canvasStore = useEpicCanvasStore.getState();
    const canvas =
      canvasStore.canvasByTabId[canvasStore.resolveTabIdForEpic(EPIC_ID) ?? ""];
    expect(
      Object.values(canvas?.tilesByInstanceId ?? {}).some(
        (tile) => tile?.id === botId,
      ),
    ).toBe(true);

    // A reveal finds the normal list fresh, at its top, with the bot far below.
    taskPanelLayout.scrollTo(0);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("the task is not open");
    act(() => {
      useLeftPanelStore.getState().setActivePanelId(tabId, "bots");
      const chat = chatRow(handle.store.getState().chats.byId, botId);
      revealChatInTaskPanel(handle, tabId, {
        kind: "chat",
        id: botId,
        hostId: chat?.hostId ?? handle.hostId,
        userId: chat?.userId ?? null,
        published: false,
      });
    });
    expect(searchInput().value).toBe("");
    expect(screen.queryByTestId("task-panel-bots-search-results")).toBeNull();
    const rows = screen.getAllByTestId("task-panel-bot-row");
    expect(rows.length).toBeLessThan(TOTAL);
    const row = rows.find(
      (candidate) => candidate.getAttribute("data-chat-id") === botId,
    );
    if (row === undefined)
      throw new Error("the revealed bot's row is not mounted");
    expect(row.getAttribute("data-sidebar-reveal-highlighted")).toBe("true");
  });
});
