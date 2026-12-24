import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SKILL_STORE_ROUND_MS } from "@/hooks/skill-store/use-skill-store-reads";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import {
  EVERYWHERE,
  RELEASE_TASK,
  TEAM_OWNER,
  TRAYCER_SKILLS,
  WHOLE_ENVIRONMENT,
  skillOn,
  skillWithCopy,
} from "./skill-list-world";
import {
  SkillStoreShell,
  byPerson,
  deletedSkill,
  findListRow,
  minutesAgo,
  mountSkillsPage,
  searchBoxText,
  tooltipOf,
  unmountSkillsPage,
} from "./skill-store-test-support";
import {
  box,
  columnHead,
  funnel,
  mountWorld,
  openFilter,
  releaseBot,
  rowNames,
  searchBox,
  showsRows,
  showsRowsInOrder,
  skill,
  sortOf,
  table,
  ticked,
} from "./skill-store-list-test-support";

afterEach(() => {
  unmountSkillsPage();
  resetSettingsOpenIntentForTests();
});

describe("sorting", () => {
  it("starts newest first, marked on Last changed, and takes a head through its own order, that turned round, and newest first again, saying the order on hover", async () => {
    const user = mountWorld();
    await findListRow("gamma");

    await showsRowsInOrder("gamma", "alpha", "delta", "beta", "epsilon");
    expect(sortOf("Last changed")).toBe("descending");
    expect(sortOf("Name")).toBe("none");

    await user.click(columnHead("Name"));
    await showsRowsInOrder("alpha", "beta", "delta", "epsilon", "gamma");
    expect([sortOf("Name"), sortOf("Last changed")]).toEqual([
      "ascending",
      "none",
    ]);
    expect(await tooltipOf(columnHead("Name"))).toBe("A → Z");

    await user.click(columnHead("Name"));
    await showsRowsInOrder("gamma", "epsilon", "delta", "beta", "alpha");
    expect(await tooltipOf(columnHead("Name"))).toBe("Z → A");

    await user.click(columnHead("Name"));
    await showsRowsInOrder("gamma", "alpha", "delta", "beta", "epsilon");

    await user.click(columnHead("Who gets it"));
    await showsRowsInOrder("beta", "gamma", "alpha", "epsilon", "delta");
    expect(await tooltipOf(columnHead("Who gets it"))).toBe("Widest first");

    await user.click(columnHead("Last changed"));
    await user.click(columnHead("Last changed"));
    await showsRowsInOrder("epsilon", "beta", "delta", "alpha", "gamma");
    expect(await tooltipOf(columnHead("Last changed"))).toBe("Oldest first");
    expect(sortOf("Last changed")).toBe("ascending");
  });

  it("keeps the keyboard on the head that was pressed", async () => {
    const user = mountWorld();
    await findListRow("gamma");
    const head = columnHead("Name");

    head.focus();
    await user.keyboard("{Enter}");
    await showsRowsInOrder("alpha", "beta", "delta", "epsilon", "gamma");

    expect(document.activeElement).toBe(head);
  });

  it("counts two presses that land before the table has caught up", async () => {
    mountWorld();
    await findListRow("gamma");

    act(() => {
      columnHead("Name").click();
      columnHead("Name").click();
    });

    await showsRowsInOrder("gamma", "epsilon", "delta", "beta", "alpha");
  });
});

describe("the columns' filters", () => {
  it("offer each value with its count, and ticking a task ticks its bots, of which one can be unticked again", async () => {
    const user = mountWorld();
    await findListRow("gamma");
    const filter = await openFilter(user, "Who gets it");

    expect(box(filter, "All of Acme").textContent).toBe("All of Acme1");
    expect(box(filter, "Release 2.1").textContent).toBe("Release 2.12");
    expect(box(filter, "Hotfix").textContent).toBe("Hotfix1");

    await user.click(box(filter, "Release 2.1"));
    await showsRows("alpha", "delta");
    expect(ticked(filter, "Release 2.1")).toBe("true");

    // The tasks with bots, in the order of the list: Hotfix, Release 2.1.
    const [, releaseBots] = within(filter).getAllByRole("button", {
      name: "Its bots",
    });
    await user.click(releaseBots);
    expect(ticked(filter, "Release bot")).toBe("true");
    await user.click(box(filter, "Release bot"));

    await showsRows("alpha");
    expect(ticked(filter, "Release 2.1")).toBe("mixed");
  });

  it("count what ticking would show, say on the funnel how many values are ticked and which, and clear their own column", async () => {
    const user = mountWorld();
    await findListRow("gamma");
    expect(await tooltipOf(funnel("Who gets it"))).toBe("Filter");

    const who = await openFilter(user, "Who gets it");
    await user.click(box(who, "Release 2.1"));
    await user.click(box(who, "All of Acme"));
    await user.keyboard("{Escape}");

    // A task ticked with its bot is one.
    expect(funnel("Who gets it").textContent).toBe("2");
    expect(await tooltipOf(funnel("Who gets it"))).toBe(
      "Who gets it: All of Acme, Release 2.1",
    );
    const source = await openFilter(user, "Source");
    expect(box(source, "Made here").textContent).toBe("Made here2");
    expect(box(source, "acme/skills").textContent).toBe("acme/skills1");
    await user.click(box(source, "acme/skills"));
    await showsRows("alpha");
    await user.keyboard("{Escape}");

    const again = await openFilter(user, "Who gets it");
    expect(box(again, "All of Acme").textContent).toBe("All of Acme0");
    await user.click(within(again).getByRole("button", { name: "Clear" }));
    await showsRows("alpha");
    expect(ticked(again, "Release 2.1")).toBe("false");
    // The button is gone, and the keyboard goes on in the filter.
    expect(again.contains(document.activeElement)).toBe(true);
    expect(funnel("Source").textContent).toBe("1");
  });

  it("keep both of two boxes that were ticked before the table has caught up", async () => {
    const user = mountWorld();
    await findListRow("gamma");
    const filter = await openFilter(user, "Who gets it");

    act(() => {
      box(filter, "All of Acme").click();
      box(filter, "Everywhere").click();
    });

    await showsRows("beta", "gamma");
    expect([
      ticked(filter, "All of Acme"),
      ticked(filter, "Everywhere"),
    ]).toEqual(["true", "true"]);
  });

  it("search a long list of tasks and bots, keeping a task open for a bot that matches", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      skill("gamma", [releaseBot], 5),
      ...Array.from({ length: 10 }, (_, index) =>
        skill(
          `on-task-${index}`,
          [{ kind: "factory", taskId: `task-${index}`, name: `Task ${index}` }],
          10 + index,
        ),
      ),
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await findListRow("gamma");
    const filter = await openFilter(user, "Who gets it");
    const search = within(filter).getByRole("searchbox", {
      name: "Search tasks and bots",
    });

    await user.type(search, "release b");

    expect(box(filter, "Release 2.1")).toBeTruthy();
    expect(box(filter, "Release bot")).toBeTruthy();
    expect(within(filter).getAllByRole("checkbox")).toHaveLength(2);

    await user.clear(search);
    await user.type(search, "no such task");

    expect(within(filter).getByText("No matches")).toBeTruthy();
    expect(within(filter).queryAllByRole("checkbox")).toEqual([]);
  });

  it("offer no search for a short list", async () => {
    const user = mountWorld();
    await findListRow("gamma");

    const filter = await openFilter(user, "Who gets it");

    expect(within(filter).queryByRole("searchbox")).toBeNull();
  });
});

describe("the search", () => {
  function mountDescribed(): UserEvent {
    const shell = new SkillStoreShell();
    shell.skills = [
      skillWithCopy(TEAM_OWNER, "gamma", {
        places: [WHOLE_ENVIRONMENT],
        description: "Keep the build green.",
      }),
      skillWithCopy(TEAM_OWNER, "alpha", {
        places: [RELEASE_TASK],
        description: "Sort notes by urgency.\nThen label them.",
      }),
      skillOn(TEAM_OWNER, "beta-notes", [EVERYWHERE]),
    ];
    shell.traycerSkills = [...TRAYCER_SKILLS];
    mountSkillsPage(shell, "team", "admin");
    return userEvent.setup();
  }

  it("matches the name or the description in any case, and when no row is left says so with Clear, which empties the search and the ticks", async () => {
    const user = mountDescribed();
    await findListRow("gamma");

    await user.type(searchBox(), "NOTES");
    await showsRows("alpha", "beta");
    await user.clear(searchBox());
    // A description's later lines read as one line with its first.
    await user.type(searchBox(), "urgency. then");
    await showsRows("alpha");

    const filter = await openFilter(user, "Who gets it");
    await user.click(box(filter, "All of Acme"));
    await user.keyboard("{Escape}");

    expect(await screen.findByText("No skills match.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^alpha/ })).toBeNull();

    // Under the line, after the one beside Group by.
    const clears = screen.getAllByRole("button", { name: "Clear" });
    await user.click(clears[clears.length - 1]);

    await showsRows("alpha", "beta", "gamma");
    expect(searchBoxText()).toBe("");
    expect(funnel("Who gets it").textContent).toBe("");
    expect(document.activeElement).toBe(searchBox());
  });

  it("leaves the keyboard off the search after Clear on a touch screen", async () => {
    const matchMedia = window.matchMedia.bind(window);
    const touch = vi
      .spyOn(window, "matchMedia")
      .mockImplementation((query) =>
        query === "(pointer: coarse)"
          ? { ...matchMedia(query), matches: true }
          : matchMedia(query),
      );
    try {
      const user = mountDescribed();
      await findListRow("gamma");
      await user.type(searchBox(), "nothing has this");
      await screen.findByText("No skills match.");

      await user.click(screen.getByRole("button", { name: "Clear" }));

      await showsRows("alpha", "beta", "gamma");
      expect(document.activeElement).not.toBe(searchBox());
    } finally {
      touch.mockRestore();
    }
  });
});

describe("the number beside the search", () => {
  it("says how many skills there are, and of how many while a search, a tick or both leave some out", async () => {
    const user = mountWorld();
    await findListRow("gamma");
    expect(screen.getByText("5 skills")).toBeTruthy();

    await user.type(searchBox(), "eps");
    expect(await screen.findByText("1 of 5")).toBeTruthy();

    const filter = await openFilter(user, "Who gets it");
    await user.click(box(filter, "All of Acme"));
    await user.keyboard("{Escape}");
    expect(await screen.findByText("0 of 5")).toBeTruthy();

    await user.clear(searchBox());
    expect(await screen.findByText("1 of 5")).toBeTruthy();
  });

  it("says 1 skill where there is one", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [skill("gamma", [WHOLE_ENVIRONMENT], 5)];
    mountSkillsPage(shell, "team", "admin");
    await findListRow("gamma");

    expect(screen.getByText("1 skill")).toBeTruthy();
  });
});

describe("a task opened in the filter", () => {
  it("scrolls its bots into view with it, the last task's too", async () => {
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
    const user = mountWorld();
    await findListRow("gamma");
    const filter = await openFilter(user, "Who gets it");
    const [, releaseBots] = within(filter).getAllByRole("button", {
      name: "Its bots",
    });
    scrolled.mockClear();

    await user.click(releaseBots);

    const [shown] = scrolled.mock.contexts;
    if (!(shown instanceof Element)) throw new Error("nothing scrolled");
    expect(shown.contains(box(filter, "Release 2.1"))).toBe(true);
    expect(shown.contains(box(filter, "Release bot"))).toBe(true);
    scrolled.mockRestore();
  });
});

describe("while the page is on screen", () => {
  it("reads the list again every three minutes, and not while it is hidden", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const visibility = vi.spyOn(document, "visibilityState", "get");
    visibility.mockReturnValue("visible");
    try {
      const shell = new SkillStoreShell();
      shell.skills = [skill("gamma", [WHOLE_ENVIRONMENT], 60)];
      mountSkillsPage(shell, "team", "admin");
      expect(within(await findListRow("gamma")).getByText("1h")).toBeTruthy();
      // A push to a repository it follows.
      shell.skills = [skill("gamma", [WHOLE_ENVIRONMENT], 0)];

      await act(() => vi.advanceTimersByTimeAsync(SKILL_STORE_ROUND_MS));

      await waitFor(() => {
        expect(rowNames()).toEqual(["gamma"]);
        expect(within(table()).queryByText("1h")).toBeNull();
      });

      visibility.mockReturnValue("hidden");
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      const reads = shell.callsTo("list").length;
      await act(() => vi.advanceTimersByTimeAsync(2 * SKILL_STORE_ROUND_MS));

      expect(shell.callsTo("list")).toHaveLength(reads);
    } finally {
      visibility.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe("Deleted", () => {
  it("lists a removed skill with who removed it and how long ago, and Restore", async () => {
    const shell = new SkillStoreShell();
    shell.deleted = [
      deletedSkill({
        skillId: "old-rule",
        deleted: {
          version: "old-rule-gone",
          by: byPerson("Dana"),
          at: minutesAgo(2 * 60),
        },
      }),
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    const panel = await screen.findByRole("tabpanel", { name: /^Deleted/ });

    expect(within(panel).getByText("old-rule")).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Restore" })).toBeTruthy();
    expect(await tooltipOf(within(panel).getByText("Dana"))).toBe(
      "Removed by Dana, 2h ago.",
    );
    expect(within(panel).getByText(/2h$/)).toBeTruthy();
  });
});
