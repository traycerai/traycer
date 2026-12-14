import * as fixture from "./task-panel-bots-list-fixtures";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { setCloudChats } from "@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";

describe("the Bots panel lists bots and threads only", () => {
  it.each(fixture.STORED_STATES)(
    "draws no worker row, with a failed worker in the task: $name",
    async (stored) => {
      await fixture.loadStoredBlob(stored);
      fixture.testState.unreadFailures = new Set(["w2x", "r1", "aw", "zf"]);
      fixture.mount([
        ...fixture.SEED,
        fixture.archived(fixture.worker("aw", "botA", 100)),
        fixture.archived(fixture.bot("botZ", 50)),
        fixture.archived(fixture.worker("zw", "botZ", 40)),
        fixture.archived(fixture.worker("zf", "botZ", 30)),
      ]);

      expect(fixture.botRowIds()).toEqual(["botA", "botB"]);
      expect(fixture.threadTitles()).toEqual(["Thread th1"]);
      fixture.noWorkerIsDrawn();
      expect(fixture.headings()).toEqual(
        stored.archivedShown ? ["Archived"] : [],
      );
      expect(
        screen.queryAllByTestId("task-panel-archived-bot-row"),
      ).toHaveLength(stored.archivedShown ? 1 : 0);
    },
  );

  it("draws a failed worker's unread failure on no row of its own, in the Threads panel too", () => {
    fixture.testState.unreadFailures = new Set(["w3"]);
    fixture.testState.panelTab = "threads";
    fixture.mount(fixture.SEED);

    expect(screen.queryByTestId("epic-sidebar-item-w3")).toBeNull();
    expect(screen.queryAllByTestId("side-tab-failed-chip")).toEqual([]);
  });

  it("lists a teammate's bot and none of its workers", () => {
    const TB = fixture.cloudRow({ chatId: "tb", kind: "bot", parentId: null });
    const TW = fixture.cloudRow({
      chatId: "tw",
      kind: "agent",
      parentId: "tb",
    });
    setCloudChats([TB, TW]);
    fixture.testState.teammates = [fixture.teammateBot(TB)];
    fixture.mount([
      fixture.bot("botA", 900),
      fixture.worker("w1", "botA", 800),
    ]);

    expect(screen.getAllByTestId("task-panel-teammate-bot-row")).toHaveLength(
      1,
    );
    expect(screen.getByText("Cloud tb.")).toBeTruthy();
    expect(screen.queryByText("Cloud tw.")).toBeNull();
    expect(fixture.botRowIds()).toEqual(["botA"]);
  });

  it("nests a thread the person started under its bot and not one another person started", () => {
    fixture.testState.starters = {
      "th-mine": fixture.OWNER,
      "th-theirs": "teammate-1",
    };
    fixture.mount([
      fixture.bot("botA", 900),
      fixture.thread("th-mine", "botA", 800),
      fixture.thread("th-theirs", "botA", 700),
    ]);

    expect(
      screen
        .getAllByTestId("task-panel-thread-row")
        .map((row) => row.textContent),
    ).toEqual([expect.stringContaining("Thread th-mine")]);
    expect(screen.queryByText("Thread th-theirs")).toBeNull();
  });

  it("leads a thread row with the thread mark", () => {
    fixture.mount(fixture.SEED);

    expect(
      within(screen.getByTestId("task-panel-thread-row")).getByTestId(
        "thread-mark",
      ),
    ).toBeTruthy();
  });
});

describe("Show archived", () => {
  const ARCHIVED = [
    ...fixture.SEED,
    fixture.archived(fixture.worker("aw", "botA", 100)),
    fixture.archived(fixture.bot("botZ", 50)),
    fixture.archived(fixture.worker("zw", "botZ", 40)),
  ];

  it("lists an archived bot under Archived with Restore, and no archived worker, only while it is on", async () => {
    fixture.mount(ARCHIVED);
    expect(fixture.headings()).toEqual([]);

    fixture.setShowArchived(true);

    expect(fixture.headings()).toEqual(["Archived"]);
    const archivedRow = screen.getByTestId("task-panel-archived-bot-row");
    expect(archivedRow.getAttribute("data-chat-id")).toBe("botZ");
    expect(archivedRow.textContent).toContain("0 threads");
    expect(archivedRow.textContent).not.toMatch(/worker/i);
    fixture.noWorkerIsDrawn();

    await userEvent
      .setup()
      .click(within(archivedRow).getByRole("button", { name: "Restore" }));
    expect(fixture.testMocks.archiveChats.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        archived: false,
        chats: [expect.objectContaining({ chatId: "botZ" })],
      }),
    );

    fixture.setShowArchived(false);
    expect(fixture.headings()).toEqual([]);
  });

  it("draws the Archived heading with its empty note while Show archived is on and none exist", () => {
    fixture.mount(fixture.SEED);
    fixture.setShowArchived(true);

    expect(fixture.headings()).toEqual(["Archived"]);
    expect(screen.getByText("No archived bots.")).toBeTruthy();
  });

  it("reads a stored Archived only as Show archived on, keeping the saved choice", () => {
    fixture.mount(ARCHIVED);

    act(() => {
      useLeftPanelStore
        .getState()
        .setChatArchiveVisibility(
          fixture.EPIC_ID,
          CHAT_ARCHIVE_VISIBILITY.Archived,
        );
    });

    expect(fixture.headings()).toEqual(["Archived"]);
    expect(fixture.botRowIds()).toEqual(["botA", "botB"]);
    expect(
      useLeftPanelStore.getState().chatArchiveVisibilityByEpicId[
        fixture.EPIC_ID
      ],
    ).toBe(CHAT_ARCHIVE_VISIBILITY.Archived);
  });
});

describe("the Bots filter menu", () => {
  const trigger = (): HTMLElement =>
    screen.getByTestId("task-panel-bots-filter");

  async function openMenu(): Promise<UserEvent> {
    const user = userEvent.setup();
    await user.click(trigger());
    return user;
  }

  it("returns focus to the filter, pressed without focus, when its menu closes on Escape", async () => {
    fixture.mount(fixture.SEED);
    const search = screen.getByTestId("task-panel-bots-search-input");
    act(() => search.focus());
    expect(document.activeElement).toBe(search);
    fireEvent.pointerDown(trigger(), { button: 0 });
    await screen.findByRole("menu");
    await userEvent.setup().keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger()));
  });

  it("has the one item, Show archived", async () => {
    fixture.mount(fixture.SEED);
    await openMenu();

    await screen.findByRole("menuitemcheckbox", { name: "Show archived" });
    expect(
      screen.getAllByRole("menuitemcheckbox").map((item) => item.textContent),
    ).toEqual(["Show archived"]);
    expect(
      screen.queryByRole("menuitemcheckbox", { name: "Show workers" }),
    ).toBeNull();
    expect(
      screen.queryByRole("menuitemcheckbox", { name: "Working only" }),
    ).toBeNull();
  });

  it("writes Show archived to the store and lists the Archived group", async () => {
    fixture.mount([...fixture.SEED, fixture.archived(fixture.bot("botZ", 50))]);
    const user = await openMenu();

    await user.click(
      await screen.findByRole("menuitemcheckbox", { name: "Show archived" }),
    );
    expect(
      useLeftPanelStore.getState().chatArchiveVisibilityByEpicId[
        fixture.EPIC_ID
      ],
    ).toBe(CHAT_ARCHIVE_VISIBILITY.All);
    expect(fixture.headings()).toEqual(["Archived"]);

    await user.click(
      screen.getByRole("menuitemcheckbox", { name: "Show archived" }),
    );
    expect(
      useLeftPanelStore.getState().chatArchiveVisibilityByEpicId[
        fixture.EPIC_ID
      ],
    ).not.toBe(CHAT_ARCHIVE_VISIBILITY.All);
    expect(fixture.headings()).toEqual([]);
  });

  it("shows no badge with Show archived off, and counts it once on", () => {
    fixture.mount(fixture.SEED);
    expect(trigger().textContent).toBe("");

    fixture.setShowArchived(true);

    expect(trigger().textContent).toBe("1");
  });

  it("counts a stored Archived only as the one option on, and a stored workers view as none", async () => {
    await fixture.loadStoredBlob({
      workersView: { showWorkers: true, workingOnly: true },
      archiveView: CHAT_ARCHIVE_VISIBILITY.Unarchived,
    });
    fixture.mount(fixture.SEED);
    expect(trigger().textContent).toBe("");

    await fixture.loadStoredBlob({
      workersView: { showWorkers: true, workingOnly: true },
      archiveView: CHAT_ARCHIVE_VISIBILITY.Archived,
    });

    expect(trigger().textContent).toBe("1");
  });

  it("checks Show archived for a stored Archived only", async () => {
    await fixture.loadStoredBlob({
      workersView: null,
      archiveView: CHAT_ARCHIVE_VISIBILITY.Archived,
    });
    fixture.mount(fixture.SEED);
    await openMenu();

    const item = await screen.findByRole("menuitemcheckbox", {
      name: "Show archived",
    });
    expect(item.getAttribute("aria-checked")).toBe("true");
  });
});

describe("the Bots panel in the phone's drawer", () => {
  beforeEach(() => {
    fixture.testState.inDrawer = true;
  });

  it("draws the filter beside the Bots heading", () => {
    fixture.mount(fixture.SEED);

    const filter = screen.getByTestId("task-panel-bots-filter");
    const heading = screen.getByText("Bots", { exact: true });
    expect(heading.parentElement?.contains(filter)).toBe(true);
  });

  it("draws no worker row in the drawer, with a failed worker in the task", () => {
    fixture.testState.unreadFailures = new Set(["w2x"]);
    fixture.mount(fixture.SEED);

    expect(fixture.botRowIds()).toEqual(["botA", "botB"]);
    fixture.noWorkerIsDrawn();
  });
});

describe("a bot's threads, newest started first", () => {
  /** Started first and active last, started last and quiet, and between. */
  const THREADS = [
    fixture.bot("botA", 900),
    threadStarted("th-first", 100, 900),
    threadStarted("th-last", 300, 100),
    threadStarted("th-between", 200, 500),
  ];

  function threadStarted(id: string, createdAt: number, updatedAt: number) {
    return chatProjection(id, {
      title: `Thread ${id}`,
      userId: fixture.OWNER,
      hostId: fixture.HOST,
      chatKind: "thread",
      threadOf: "botA",
      parentId: "botA",
      createdAt,
      updatedAt,
    });
  }

  function rowTitles(testId: string): string[] {
    return screen
      .getAllByTestId(testId)
      .map((row) => row.textContent)
      .map((text) => /Thread th-[a-z]+/.exec(text)?.[0] ?? text);
  }

  it("lists the threads the person started under their bot by when each was started", () => {
    fixture.mount(THREADS);

    expect(rowTitles("task-panel-thread-row")).toEqual([
      "Thread th-last",
      "Thread th-between",
      "Thread th-first",
    ]);
  });

  it("lists them in the Threads panel the same way", () => {
    fixture.testState.panelTab = "threads";
    fixture.mount(THREADS);

    expect(rowTitles("task-panel-threads-row")).toEqual([
      "Thread th-last",
      "Thread th-between",
      "Thread th-first",
    ]);
  });
});
