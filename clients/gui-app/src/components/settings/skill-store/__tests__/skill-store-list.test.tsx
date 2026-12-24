import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BotSkillsField } from "@/components/task-bots/bot-skills-field";
import { SKILL_STORE_ROUND_MS } from "@/hooks/skill-store/use-skill-store-reads";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import {
  EVERYWHERE,
  HOTFIX_BOT,
  RELEASE_BOT,
  RELEASE_TASK,
  RELEASE_TASK_ID,
  TEAM_OWNER,
  TRAYCER_SKILLS,
  WHOLE_ENVIRONMENT,
  skillOn,
  skillWithCopy,
} from "./skill-list-world";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  PERSONAL_ENVIRONMENT_ID,
  SkillStoreShell,
  byPerson,
  deletedSkill,
  findListRow,
  minutesAgo,
  mountSkillsPage,
  mountSkillsPageBesideChat,
  searchBoxText,
  taskBotRow,
  tooltipOf,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  type Place,
} from "./skill-store-test-support";

afterEach(() => {
  unmountSkillsPage();
  resetSettingsOpenIntentForTests();
});

const releaseBot: Place = { ...RELEASE_BOT, taskName: "Release 2.1" };
const hotfixBot: Place = { ...HOTFIX_BOT, taskName: "Hotfix" };

function skill(
  name: string,
  places: readonly Place[],
  minutes: number,
): ListedSkill {
  return skillWithCopy(TEAM_OWNER, name, {
    places,
    changedAt: minutesAgo(minutes),
  });
}

/** Skills on the environment, Everywhere, a task and bots, newest first as listed here. */
function world(): ListedSkill[] {
  return [
    skill("gamma", [WHOLE_ENVIRONMENT], 5),
    {
      ...skill("alpha", [RELEASE_TASK], 10),
      source: { kind: "repo", label: "acme/skills", home: "git" },
    },
    skill("delta", [releaseBot], 15),
    skill("beta", [EVERYWHERE], 20),
    skill("epsilon", [hotfixBot], 25),
  ];
}
const WORLD_NAMES = ["gamma", "alpha", "delta", "beta", "epsilon"];

function mountWorld(): UserEvent {
  const shell = new SkillStoreShell();
  shell.skills = world();
  mountSkillsPage(shell, "team", "admin");
  return userEvent.setup();
}

function table(): HTMLElement {
  return screen.getByRole("table", { name: "Skills" });
}

/** The world's skills on screen, top to bottom. */
function rowNames(): string[] {
  return within(table())
    .getAllByRole("button")
    .flatMap((button) =>
      WORLD_NAMES.filter((name) => button.textContent.startsWith(name)),
    );
}

/** The rows on screen once they are `names`, in any order: the table follows the search a moment later. */
async function showsRows(...names: readonly string[]): Promise<void> {
  await waitFor(() => {
    expect(rowNames().toSorted()).toEqual(names.toSorted());
  });
}

async function showsRowsInOrder(...names: readonly string[]): Promise<void> {
  await waitFor(() => {
    expect(rowNames()).toEqual(names);
  });
}

function columnHead(name: string): HTMLElement {
  return within(table()).getByRole("button", { name });
}

function sortOf(name: string): string | null {
  const head = columnHead(name).closest('[role="columnheader"]');
  if (head === null) throw new Error(`no column ${name}`);
  return head.getAttribute("aria-sort");
}

function funnel(column: "Who gets it" | "Source"): HTMLElement {
  return screen.getByRole("button", { name: `Filter ${column}` });
}

async function openFilter(
  user: UserEvent,
  column: "Who gets it" | "Source",
): Promise<HTMLElement> {
  await user.click(funnel(column));
  return screen.findByRole("dialog", { name: `Filter ${column}` });
}

function startingWith(label: string): RegExp {
  return new RegExp(`^${label.replaceAll(".", "\\.")}`);
}

/** The box of a filter's value, by what it starts with. */
function box(filter: HTMLElement, label: string): HTMLElement {
  return within(filter).getByRole("checkbox", { name: startingWith(label) });
}

function ticked(filter: HTMLElement, label: string): string | null {
  return box(filter, label).getAttribute("aria-checked");
}

async function groupBy(
  user: UserEvent,
  choice: "None" | "Who gets it" | "Source",
): Promise<void> {
  await user.click(screen.getByRole("button", { name: /^Group by/ }));
  await user.click(await screen.findByRole("menuitemradio", { name: choice }));
}

async function pressInGroupMenu(user: UserEvent, item: string): Promise<void> {
  await user.click(screen.getByRole("button", { name: /^Group by/ }));
  await user.click(await screen.findByRole("menuitem", { name: item }));
}

/** A heading over rows, by what it starts with. */
function heading(label: string): HTMLElement {
  return within(table()).getByRole("button", { name: startingWith(label) });
}

function headingIsOpen(label: string): boolean {
  return heading(label).getAttribute("aria-expanded") === "true";
}

const BOT_LINE = "Everything that reaches Release bot.";

function searchBox(): HTMLElement {
  return screen.getByRole("searchbox", { name: "Search skills" });
}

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

describe("Group by", () => {
  it("puts the rows under headings by who gets it, each with its count and a dot where something waits, which fold", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      ...world(),
      {
        ...skill("zeta", [RELEASE_TASK, hotfixBot], 30),
        waiting: [waitingChange({ version: "w1" })],
      },
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await findListRow("gamma");

    await groupBy(user, "Who gets it");

    await waitFor(() => {
      expect(heading("Release 2.1").textContent).toContain("3");
    });
    expect(
      within(heading("Release 2.1")).getByText("A change is waiting."),
    ).toBeTruthy();
    expect(
      within(heading("All of Acme")).queryByText("A change is waiting."),
    ).toBeNull();
    // Where the heading is a row's only place, its cell says nothing more.
    expect(
      within(await findListRow("gamma")).queryByText("All of Acme", {
        selector: "[aria-hidden] *",
      }),
    ).toBeNull();
    for (const row of screen.getAllByRole("button", { name: /zeta/ }))
      expect(row.textContent).toContain("Hotfix bot");

    await user.click(heading("All of Acme"));
    await showsRows("alpha", "delta", "beta", "epsilon");
    expect(headingIsOpen("All of Acme")).toBe(false);
  });

  it("starts a repository's heading folded, says how it comes in by all its skills, and folds or opens every heading from the menu", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      ...world(),
      {
        ...skill("copied", [WHOLE_ENVIRONMENT], 40),
        source: { kind: "repo", label: "acme/skills", home: "traycer" },
      },
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await findListRow("gamma");

    await groupBy(user, "Source");

    await waitFor(() => {
      expect(headingIsOpen("acme/skills")).toBe(false);
    });
    expect(headingIsOpen("Made here")).toBe(true);
    expect(heading("acme/skills").textContent).toContain("Followed");
    expect(screen.queryByRole("button", { name: /^alpha/ })).toBeNull();

    // A search that leaves only the imported one still says it is followed.
    await user.type(searchBox(), "copied");
    await waitFor(() => {
      expect(heading("acme/skills").textContent).toContain("1");
    });
    expect(heading("acme/skills").textContent).toContain("Followed");
    await user.clear(searchBox());

    await pressInGroupMenu(user, "Open all");
    await showsRows(...WORLD_NAMES);
    // The source is in the heading, so the row's cell is empty.
    expect((await findListRow("gamma")).textContent).not.toContain("Made here");

    await pressInGroupMenu(user, "Fold all");
    await showsRows();
    expect(headingIsOpen("Made here")).toBe(false);
  });

  it("opens a repository's heading that is ticked", async () => {
    const user = mountWorld();
    await findListRow("gamma");
    const source = await openFilter(user, "Source");
    await user.click(box(source, "acme/skills"));
    await user.keyboard("{Escape}");

    await groupBy(user, "Source");

    await showsRows("alpha");
    expect(headingIsOpen("acme/skills")).toBe(true);
  });

  it("shows Clear while anything is ticked or grouped, which clears both, keeps the search and the sort, and gives the keyboard to the search", async () => {
    const user = mountWorld();
    await findListRow("gamma");
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
    await user.type(searchBox(), "a");
    await user.click(columnHead("Name"));
    await groupBy(user, "Who gets it");
    const filter = await openFilter(user, "Who gets it");
    await user.click(box(filter, "All of Acme"));
    await user.keyboard("{Escape}");
    await showsRows("gamma");

    await user.click(screen.getByRole("button", { name: "Clear" }));

    // "epsilon" is the one name with no "a".
    await showsRowsInOrder("alpha", "beta", "delta", "gamma");
    expect(searchBoxText()).toBe("a");
    expect(funnel("Who gets it").textContent).toBe("");
    expect(
      within(table()).queryByRole("button", { name: /^All of Acme/ }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
    expect(document.activeElement).toBe(searchBox());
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

describe("the table's row numbers", () => {
  /** The `aria-rowindex` of every row the table holds, top to bottom. */
  function rowIndexes(): number[] {
    return within(table())
      .getAllByRole("row")
      .map((row) => Number(row.getAttribute("aria-rowindex")));
  }

  function upTo(count: number): number[] {
    return Array.from({ length: count }, (_, index) => index + 1);
  }

  it("number the heads and every row, and with headings each heading too, but not what a folded one holds", async () => {
    const user = mountWorld();
    await findListRow("gamma");
    expect(table().getAttribute("aria-rowcount")).toBe("6");
    expect(rowIndexes()).toEqual(upTo(6));

    await groupBy(user, "Who gets it");
    // The heads, four headings and five rows.
    await waitFor(() => {
      expect(table().getAttribute("aria-rowcount")).toBe("10");
    });
    expect(rowIndexes()).toEqual(upTo(10));

    await user.click(heading("Release 2.1"));
    await waitFor(() => {
      expect(table().getAttribute("aria-rowcount")).toBe("8");
    });
    expect(rowIndexes()).toEqual(upTo(8));
  });
});

describe("a heading that folds", () => {
  it("scrolls into view, since a long group folded from its middle ends above it", async () => {
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
    const user = mountWorld();
    await findListRow("gamma");
    await groupBy(user, "Who gets it");
    const folded = heading("Release 2.1");
    scrolled.mockClear();

    await user.click(folded);

    expect(scrolled.mock.contexts).toEqual([folded]);
    scrolled.mockRestore();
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

describe("what was set on the list", () => {
  it("survives a visit to another tab, and another environment starts plain", async () => {
    const shell = new SkillStoreShell();
    shell.skills = world();
    shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
      skillOn(TEAM_OWNER, "personal-one", [WHOLE_ENVIRONMENT]),
    ]);
    mountSkillsPage(shell, "team", "admin");
    // The case goes to Personal too.
    shell.environmentId = null;
    const user = userEvent.setup();
    await findListRow("gamma");
    await user.click(columnHead("Name"));
    await groupBy(user, "Who gets it");
    const filter = await openFilter(user, "Who gets it");
    await user.click(box(filter, "Release 2.1"));
    await user.keyboard("{Escape}");
    await user.click(heading("Release 2.1"));
    await showsRows();

    await user.click(screen.getByRole("tab", { name: "Deleted" }));
    await user.click(screen.getByRole("tab", { name: "Skills" }));

    expect(sortOf("Name")).toBe("ascending");
    expect(funnel("Who gets it").textContent).toBe("1");
    expect(headingIsOpen("Release 2.1")).toBe(false);

    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick({ kind: "personal" });
    });

    await findListRow("personal-one");
    expect(sortOf("Last changed")).toBe("descending");
    expect(funnel("Who gets it").textContent).toBe("");
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
  });
});

describe("a bot's Browse", () => {
  /**
   * The team's page with the Release bot's settings beside it, on `skills`:
   * pressing Browse there is how the list is opened for the bot.
   */
  function mountBesideBot(skills: readonly ListedSkill[]): UserEvent {
    const shell = new SkillStoreShell();
    shell.places = [
      taskBotRow({
        taskId: RELEASE_TASK_ID,
        taskName: "Release 2.1",
        chatId: "chat-release",
        name: "Release bot",
        appearance: null,
        environment: ACME_PLACE,
      }),
    ];
    shell.skills = [...skills];
    mountSkillsPageBesideChat(
      shell,
      "admin",
      <BotSkillsField taskId={RELEASE_TASK_ID} chatId="chat-release" />,
    );
    // The page is on the bot's environment already, so Browse changes what is
    // set on a list that is on screen.
    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: ENVIRONMENT_ID });
    });
    return userEvent.setup();
  }

  const docsBot = { ...releaseBot, chatId: "chat-docs", name: "Docs bot" };

  async function browse(user: UserEvent): Promise<void> {
    await user.click(screen.getByRole("button", { name: "Browse" }));
    await screen.findByText(BOT_LINE);
  }

  it("opens the list on what reaches the bot: the environment, Everywhere, its task and itself, with nothing searched or grouped", async () => {
    // The bot has no skill of its own, and another bot of its task has one.
    const user = mountBesideBot([
      ...world().filter(({ skillId }) => skillId !== "delta"),
      skill("docs-only", [docsBot], 30),
    ]);
    await findListRow("epsilon");
    await user.type(searchBox(), "eps");
    await groupBy(user, "Source");
    expect(screen.queryByText(BOT_LINE)).toBeNull();

    await browse(user);

    await showsRows("alpha", "beta", "gamma");
    expect(screen.queryByRole("button", { name: /^docs-only/ })).toBeNull();
    expect(searchBoxText()).toBe("");
    expect(
      within(table()).queryByRole("button", { name: /^Made here/ }),
    ).toBeNull();
    expect(await tooltipOf(funnel("Who gets it"))).toBe(
      "Who gets it: All of Acme, Everywhere, Release 2.1, Release bot",
    );
  });

  it("says what the list is over a search, a grouping, a Source tick and a visit to another tab, until who gets it changes, also back again", async () => {
    const user = mountBesideBot(world());
    await findListRow("epsilon");
    await browse(user);

    await user.type(searchBox(), "a");
    await groupBy(user, "Who gets it");
    const source = await openFilter(user, "Source");
    await user.click(box(source, "Made here"));
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("tab", { name: "Deleted" }));
    await user.click(screen.getByRole("tab", { name: "Skills" }));
    expect(screen.getByText(BOT_LINE)).toBeTruthy();

    const who = await openFilter(user, "Who gets it");
    await user.click(box(who, "Everywhere"));
    await waitFor(() => {
      expect(screen.queryByText(BOT_LINE)).toBeNull();
    });
    await user.click(box(who, "Everywhere"));
    expect(ticked(who, "Everywhere")).toBe("true");
    expect(screen.queryByText(BOT_LINE)).toBeNull();
  });

  it("no longer says it after Clear", async () => {
    const user = mountBesideBot(world());
    await findListRow("epsilon");
    await browse(user);

    await user.click(screen.getByRole("button", { name: "Clear" }));

    await showsRows(...WORLD_NAMES);
    expect(screen.queryByText(BOT_LINE)).toBeNull();
  });

  it("marks a skill the bot does not use, having another of its name, only while the list is the bot's", async () => {
    const user = mountBesideBot([
      skillWithCopy(TEAM_OWNER, "gamma", {
        places: [releaseBot],
        name: "review",
      }),
      skillWithCopy(TEAM_OWNER, "beta", {
        places: [WHOLE_ENVIRONMENT],
        name: "review",
      }),
    ]);
    await screen.findAllByRole("button", { name: /^review/ });
    expect(screen.queryByText("not in use")).toBeNull();

    await browse(user);

    const marked = await screen.findByText("not in use");
    const row = marked.closest("button");
    expect(row?.textContent).toContain("All of Acme");
    expect(await tooltipOf(marked)).toBe(
      "Another skill with this name is used instead.",
    );

    const who = await openFilter(user, "Who gets it");
    await user.click(box(who, "Everywhere"));

    await waitFor(() => {
      expect(screen.queryByText("not in use")).toBeNull();
    });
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
