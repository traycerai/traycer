import "../../../../../__tests__/test-browser-apis";
import { act, screen, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { OWN_SOURCE_NAME } from "@/lib/skill-store/skill-store-words";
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
  findListRow,
  mountSkillsPage,
  searchBoxText,
  tooltipOf,
  unmountSkillsPage,
} from "./skill-store-test-support";
import {
  WORLD_NAMES,
  box,
  chips,
  columnHead,
  filterButton,
  mountWorld,
  openFilter,
  releaseBot,
  searchBox,
  showsRows,
  showsRowsInOrder,
  sortBy,
  sortedBy,
  sortsOffered,
  skill,
  sortOf,
  ticked,
} from "./skill-store-list-test-support";

afterEach(() => {
  unmountSkillsPage();
  resetSettingsOpenIntentForTests();
});

describe("sorting", () => {
  it("starts newest first, marked on no head, and takes a head through its own order, that turned round, and newest first again, which Sort by says, saying the order on hover", async () => {
    const user = mountWorld();
    await findListRow("gamma");

    await showsRowsInOrder("gamma", "alpha", "delta", "beta", "epsilon");
    expect(sortedBy()).toBe("Last changed");
    for (const head of ["Skill", "Who gets it", "Source", "Mode"])
      expect(sortOf(head)).toBe("none");

    await user.click(columnHead("Skill"));
    expect(sortedBy()).toBe("Name");
    await showsRowsInOrder("alpha", "beta", "delta", "epsilon", "gamma");
    expect([sortOf("Skill"), sortOf("Source")]).toEqual(["ascending", "none"]);
    expect(await tooltipOf(columnHead("Skill"))).toBe("A → Z");

    await user.click(columnHead("Skill"));
    await showsRowsInOrder("gamma", "epsilon", "delta", "beta", "alpha");
    expect(await tooltipOf(columnHead("Skill"))).toBe("Z → A");
    expect(sortedBy()).toBe("Name");

    await user.click(columnHead("Skill"));
    await showsRowsInOrder("gamma", "alpha", "delta", "beta", "epsilon");
    expect(sortedBy()).toBe("Last changed");

    await user.click(columnHead("Who gets it"));
    expect(sortedBy()).toBe("Who gets it");
    await showsRowsInOrder("beta", "gamma", "alpha", "epsilon", "delta");
    expect(await tooltipOf(columnHead("Who gets it"))).toBe("Widest first");
  });

  it("orders the rows by what is chosen in Sort by, in that column's own order, also after its head turned it round", async () => {
    const user = mountWorld();
    await findListRow("gamma");
    expect(await sortsOffered(user)).toEqual([
      "Last changed",
      "Name",
      "Who gets it",
      "Source",
      "Mode",
    ]);

    await sortBy(user, "Name");
    await showsRowsInOrder("alpha", "beta", "delta", "epsilon", "gamma");
    expect(sortOf("Skill")).toBe("ascending");
    await user.click(columnHead("Skill"));
    expect(sortOf("Skill")).toBe("descending");
    await sortBy(user, "Name");
    await showsRowsInOrder("alpha", "beta", "delta", "epsilon", "gamma");
    expect(sortOf("Skill")).toBe("ascending");

    await sortBy(user, "Who gets it");
    await showsRowsInOrder("beta", "gamma", "alpha", "epsilon", "delta");
    expect(sortOf("Who gets it")).toBe("ascending");
    for (const column of ["Source", "Mode"]) {
      await sortBy(user, column);
      expect([sortedBy(), sortOf(column)]).toEqual([column, "ascending"]);
    }

    await sortBy(user, "Last changed");
    await showsRowsInOrder("gamma", "alpha", "delta", "beta", "epsilon");
    for (const head of ["Skill", "Who gets it", "Source", "Mode"])
      expect(sortOf(head)).toBe("none");
  });

  it("keeps the keyboard on the head that was pressed", async () => {
    const user = mountWorld();
    await findListRow("gamma");
    const head = columnHead("Skill");

    head.focus();
    await user.keyboard("{Enter}");
    await showsRowsInOrder("alpha", "beta", "delta", "epsilon", "gamma");

    expect(document.activeElement).toBe(head);
  });

  it("counts two presses that land before the table has caught up", async () => {
    mountWorld();
    await findListRow("gamma");

    act(() => {
      columnHead("Skill").click();
      columnHead("Skill").click();
    });

    await showsRowsInOrder("gamma", "epsilon", "delta", "beta", "alpha");
  });
});

describe("the filter", () => {
  it("offer each value with its count, and ticking a task ticks its bots, of which one can be unticked again", async () => {
    const user = mountWorld();
    await findListRow("gamma");
    const filter = await openFilter(user);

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

  it("counts what ticking would show, and shows each tick as a chip that takes it off", async () => {
    const user = mountWorld();
    await findListRow("gamma");
    expect(chips()).toEqual([]);

    const filter = await openFilter(user);
    await user.click(box(filter, "Release 2.1"));
    await user.click(box(filter, "All of Acme"));
    expect(box(filter, OWN_SOURCE_NAME).textContent).toBe(
      `${OWN_SOURCE_NAME}2`,
    );
    expect(box(filter, "acme/skills").textContent).toBe("acme/skills1");
    await user.click(box(filter, "acme/skills"));
    await showsRows("alpha");
    expect(box(filter, "All of Acme").textContent).toBe("All of Acme0");
    await user.keyboard("{Escape}");

    // A task ticked with its bot is one.
    expect(chips()).toEqual(["acme/skills", "All of Acme", "Release 2.1"]);
    expect(filterButton().getAttribute("aria-label")).toBe("Filter, 3 on");

    await user.click(
      screen.getByRole("button", { name: "Remove acme/skills" }),
    );
    await showsRows("gamma", "alpha", "delta");
    await user.type(searchBox(), "a");
    await user.click(screen.getByRole("button", { name: "Clear filters" }));

    // "epsilon" is the one name with no "a".
    await showsRows("gamma", "alpha", "delta", "beta");
    expect(chips()).toEqual([]);
    expect(searchBoxText()).toBe("a");
  });

  it("gives the keyboard to the search when its last chip is taken off by a key", async () => {
    const user = mountWorld();
    await findListRow("gamma");
    const filter = await openFilter(user);
    await user.click(box(filter, "Acme and everyone's Personal"));
    await user.keyboard("{Escape}");
    await showsRows("beta");

    screen
      .getByRole("button", { name: "Remove Acme and everyone's Personal" })
      .focus();
    await user.keyboard("{Enter}");

    await showsRows(...WORLD_NAMES);
    expect(document.activeElement).toBe(searchBox());
  });

  it("keep both of two boxes that were ticked before the table has caught up", async () => {
    const user = mountWorld();
    await findListRow("gamma");
    const filter = await openFilter(user);

    act(() => {
      box(filter, "All of Acme").click();
      box(filter, "Acme and everyone's Personal").click();
    });

    await showsRows("beta", "gamma");
    expect([
      ticked(filter, "All of Acme"),
      ticked(filter, "Acme and everyone's Personal"),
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
    const filter = await openFilter(user);
    const search = within(filter).getByRole("searchbox", {
      name: "Search Who gets it",
    });

    const listed = search.closest("section");
    if (listed === null) throw new Error("the search is over no list");

    await user.type(search, "release b");

    expect(box(listed, "Release 2.1")).toBeTruthy();
    expect(box(listed, "Release bot")).toBeTruthy();
    expect(within(listed).getAllByRole("checkbox")).toHaveLength(2);

    await user.clear(search);
    await user.type(search, "no such task");

    expect(within(listed).getByText("No matches")).toBeTruthy();
    expect(within(listed).queryAllByRole("checkbox")).toEqual([]);
  });

  it("offer no search for a short list", async () => {
    const user = mountWorld();
    await findListRow("gamma");

    const filter = await openFilter(user);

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

    const filter = await openFilter(user);
    await user.click(box(filter, "All of Acme"));
    await user.keyboard("{Escape}");

    expect(await screen.findByText("No skills match.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "alpha" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Clear" }));

    await showsRows("alpha", "beta", "gamma");
    expect(searchBoxText()).toBe("");
    expect(chips()).toEqual([]);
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

    const filter = await openFilter(user);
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
    const filter = await openFilter(user);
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
      await findListRow("gamma");
      // A push to a repository it follows.
      shell.skills = [skill("alpha", [WHOLE_ENVIRONMENT], 0)];

      await act(() => vi.advanceTimersByTimeAsync(SKILL_STORE_ROUND_MS));

      await showsRows("alpha");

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
