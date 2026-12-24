import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BotSkillsField } from "@/components/task-bots/bot-skills-field";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import {
  RELEASE_TASK,
  RELEASE_TASK_ID,
  TEAM_OWNER,
  WHOLE_ENVIRONMENT,
  skillOn,
  skillWithCopy,
} from "./skill-list-world";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  PERSONAL_ENVIRONMENT_ID,
  SkillStoreShell,
  findListRow,
  mountSkillsPage,
  mountSkillsPageBesideChat,
  searchBoxText,
  taskBotRow,
  tooltipOf,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
} from "./skill-store-test-support";
import {
  WORLD_NAMES,
  box,
  columnHead,
  funnel,
  hotfixBot,
  mountWorld,
  openFilter,
  releaseBot,
  searchBox,
  showsRows,
  showsRowsInOrder,
  skill,
  sortOf,
  startingWith,
  table,
  ticked,
  world,
} from "./skill-store-list-test-support";

afterEach(() => {
  unmountSkillsPage();
  resetSettingsOpenIntentForTests();
});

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
