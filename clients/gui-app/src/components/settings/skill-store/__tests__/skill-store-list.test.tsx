import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import {
  SkillStoreShell,
  findListRow,
  levelPill,
  listedSkill,
  type ListedSkill,
  type Place,
  minutesAgo,
  mountSkillsPage,
  pageTab,
  unmountSkillsPage,
  waitingChange,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

function skillAt(
  name: string,
  places: Place[],
  fields: { readonly description: string | null; readonly changedAt: number },
): ListedSkill {
  return listedSkill({
    skillId: name,
    inUse: {
      version: `${name}-v1`,
      name,
      description: fields.description,
      places,
      changedAt: fields.changedAt,
      usedInstead: null,
    },
  });
}

const BOT = (name: string | null, chatId: string): Place => ({
  kind: "bot",
  chatId,
  name,
});
const TASK = (name: string | null, taskId: string): Place => ({
  kind: "factory",
  taskId,
  name,
});

/** Two skills for the whole environment, three for bots, one for a task. */
function mixedShell(): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [
    skillAt("zeta", [{ kind: "environment" }], {
      description: "Last in the alphabet.",
      changedAt: minutesAgo(3 * 60),
    }),
    skillAt("t1", [TASK("Build", "task-build")], {
      description: null,
      changedAt: minutesAgo(2 * 24 * 60),
    }),
    skillAt("b2", [BOT("Scribe", "chat-scribe")], {
      description: "Checks the diff.",
      changedAt: minutesAgo(10),
    }),
    skillAt("alpha", [{ kind: "environment" }], {
      description: null,
      changedAt: minutesAgo(0),
    }),
    skillAt("c1", [BOT("Atlas", "chat-atlas")], {
      description: null,
      changedAt: minutesAgo(10),
    }),
    skillAt("b1", [BOT("Scribe", "chat-scribe")], {
      description: null,
      changedAt: minutesAgo(10),
    }),
  ];
  return shell;
}

function skillList(): HTMLElement {
  return screen.getByLabelText("Skills");
}

/** The skills' names in the order the list draws them. */
function namesInOrder(names: readonly string[]): string[] {
  const rows = within(skillList()).getAllByRole("button");
  return rows.map((row) => {
    const name = names.find((candidate) =>
      row.textContent.startsWith(candidate),
    );
    if (name === undefined)
      throw new Error(`unexpected row: ${row.textContent}`);
    return name;
  });
}

/** The list top to bottom: a group's heading as its text, a row as its skill's name. */
function groupedRows(names: readonly string[]): string[] {
  return Array.from(skillList().children).map((child) => {
    if (child.tagName !== "BUTTON") return child.textContent;
    const name = names.find((candidate) =>
      child.textContent.startsWith(candidate),
    );
    if (name === undefined)
      throw new Error(`unexpected row: ${child.textContent}`);
    return name;
  });
}

describe("the list of skills", () => {
  it("draws the whole environment's skills first, then bots', then tasks', each by name, with bots and tasks grouped under their names", async () => {
    mountSkillsPage(mixedShell(), "team", "admin");
    const user = userEvent.setup();
    await screen.findByLabelText("Skills");
    await screen.findByText("alpha");

    expect(namesInOrder(["alpha", "zeta", "c1", "b1", "b2", "t1"])).toEqual([
      "alpha",
      "zeta",
      "c1",
      "b1",
      "b2",
      "t1",
    ]);

    await user.click(screen.getByRole("button", { name: /^Bots/ }));
    expect(skillList().textContent).toMatch(/^Atlas.*c1.*Scribe.*b1.*b2/s);
    expect(within(skillList()).queryByText("alpha")).toBeNull();
  });

  it("counts every filter over the whole list, whatever is typed in the search", async () => {
    mountSkillsPage(mixedShell(), "team", "admin");
    const user = userEvent.setup();
    await screen.findByText("alpha");

    expect(levelPill("All", 6).getAttribute("aria-pressed")).toBe("true");
    expect(levelPill("Team", 2)).toBeTruthy();
    expect(levelPill("Bots", 3)).toBeTruthy();
    expect(levelPill("Tasks", 1)).toBeTruthy();

    await user.type(
      screen.getByRole("searchbox", { name: "Search skills" }),
      "alpha",
    );

    expect(levelPill("All", 6)).toBeTruthy();
    expect(levelPill("Bots", 3)).toBeTruthy();
  });

  it("chooses one level at a time and shows only its skills", async () => {
    mountSkillsPage(mixedShell(), "team", "admin");
    const user = userEvent.setup();
    await screen.findByText("alpha");

    await user.click(screen.getByRole("button", { name: /^Tasks/ }));

    expect(
      screen
        .getByRole("button", { name: /^Tasks/ })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.getByRole("button", { name: /^All/ }).getAttribute("aria-pressed"),
    ).toBe("false");
    expect(namesInOrder(["t1"])).toEqual(["t1"]);
  });

  it("reads Personal where a person's own environment reads Team", async () => {
    mountSkillsPage(mixedShell(), "personal", "owner");
    await screen.findByText("alpha");

    expect(levelPill("Personal", 2)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Team/ })).toBeNull();
  });

  it("narrows by name, by description and by place as it is typed, says so when nothing matches, and brings everything back when cleared", async () => {
    mountSkillsPage(mixedShell(), "team", "admin");
    const user = userEvent.setup();
    await screen.findByText("alpha");
    const search = screen.getByRole("searchbox", { name: "Search skills" });
    const everyName = ["alpha", "zeta", "c1", "b1", "b2", "t1"];

    await user.type(search, "zet");
    expect(namesInOrder(everyName)).toEqual(["zeta"]);

    await user.clear(search);
    await user.type(search, "the diff");
    expect(namesInOrder(everyName)).toEqual(["b2"]);

    await user.clear(search);
    await user.type(search, "scribe");
    expect(namesInOrder(everyName)).toEqual(["b1", "b2"]);

    await user.clear(search);
    await user.type(search, "no such skill");
    expect(screen.getByText("No skills match.")).toBeTruthy();
    expect(within(skillList()).queryAllByRole("button")).toEqual([]);

    await user.clear(search);
    expect(namesInOrder(everyName)).toHaveLength(6);
  });

  it("says there are no skills yet, and draws no strip, for an empty store", async () => {
    mountSkillsPage(new SkillStoreShell(), "team", "admin");

    expect(await screen.findByText("No skills yet.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Needs approval" })).toBeNull();
  });

  it("writes a row's place, one line of its description and its age", async () => {
    mountSkillsPage(mixedShell(), "team", "admin");
    await screen.findByText("alpha");
    const row = within(skillList()).getByRole("button", { name: /^b2/ });

    expect(within(row).getByText("Scribe")).toBeTruthy();
    expect(within(row).getByText("Checks the diff.")).toBeTruthy();
    expect(within(row).getByText("10m")).toBeTruthy();
    expect(
      within(
        within(skillList()).getByRole("button", { name: /^t1/ }),
      ).getByText("2d"),
    ).toBeTruthy();
    expect(
      within(
        within(skillList()).getByRole("button", { name: /^zeta/ }),
      ).getByText("3h"),
    ).toBeTruthy();
    expect(
      within(
        within(skillList()).getByRole("button", { name: /^alpha/ }),
      ).getByText("now"),
    ).toBeTruthy();
  });

  it("draws a description's later lines on the one line the row shows", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      skillAt("careful", [{ kind: "environment" }], {
        description: "Review before merging.\nThen label it.",
        changedAt: minutesAgo(10),
      }),
    ];
    mountSkillsPage(shell, "team", "admin");

    const row = await screen.findByRole("button", { name: /^careful/ });

    expect(
      within(row).getByText("Review before merging. Then label it."),
    ).toBeTruthy();

    const user = userEvent.setup();
    await user.type(
      screen.getByRole("searchbox", { name: "Search skills" }),
      "merging. Then",
    );

    expect(screen.getByRole("button", { name: /^careful/ })).toBeTruthy();
  });

  it("names a bot or task the person cannot open only as a bot or a task", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      skillAt("private-bot", [BOT(null, "chat-x")], {
        description: null,
        changedAt: minutesAgo(10),
      }),
      skillAt("private-task", [TASK(null, "task-x")], {
        description: null,
        changedAt: minutesAgo(10),
      }),
    ];
    mountSkillsPage(shell, "team", "admin");

    const bot = await screen.findByRole("button", { name: /^private-bot/ });
    const task = screen.getByRole("button", { name: /^private-task/ });

    expect(within(bot).getByText("A bot")).toBeTruthy();
    expect(within(task).getByText("A task")).toBeTruthy();
  });

  it("words a skill's place for the team's environment and for a person's own", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      skillAt("everywhere", [{ kind: "all_users" }], {
        description: null,
        changedAt: minutesAgo(10),
      }),
      skillAt("whole", [{ kind: "environment" }], {
        description: null,
        changedAt: minutesAgo(10),
      }),
    ];
    mountSkillsPage(shell, "team", "admin");

    const everywhere = await screen.findByRole("button", {
      name: /^everywhere/,
    });
    const whole = screen.getByRole("button", { name: /^whole/ });

    expect(within(everywhere).getByText("Everywhere")).toBeTruthy();
    expect(within(whole).getByText("Team")).toBeTruthy();
  });

  it("words a team's skill in a person's own environment with the team's name, or A team without one", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      {
        ...skillAt("from-acme", [{ kind: "all_users" }], {
          description: null,
          changedAt: minutesAgo(10),
        }),
        owner: { kind: "team", name: "Acme" },
      },
      {
        ...skillAt("from-nobody", [{ kind: "all_users" }], {
          description: null,
          changedAt: minutesAgo(10),
        }),
        owner: { kind: "team", name: null },
      },
      skillAt("mine", [{ kind: "environment" }], {
        description: null,
        changedAt: minutesAgo(10),
      }),
    ];
    mountSkillsPage(shell, "personal", "owner");

    expect(
      within(
        await screen.findByRole("button", { name: /^from-acme/ }),
      ).getByText("Acme"),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("button", { name: /^from-nobody/ })).getByText(
        "A team",
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("button", { name: /^mine/ })).getByText(
        "Personal",
      ),
    ).toBeTruthy();
  });

  it("shows a skill that applies in more than one place by its widest, with +N for the rest", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      skillAt(
        "wide",
        [
          BOT("Scribe", "chat-scribe"),
          { kind: "environment" },
          TASK("Build", "task-build"),
        ],
        { description: null, changedAt: minutesAgo(10) },
      ),
    ];
    mountSkillsPage(shell, "team", "admin");

    const row = await screen.findByRole("button", { name: /^wide/ });

    expect(within(row).getByText("Team +2")).toBeTruthy();
  });
});

describe("the Bots and Tasks filters", () => {
  it("show every skill that applies to a bot or task, each under every bot or task it is given to, and count each skill once", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      skillAt(
        "alpha-skill",
        [BOT("Atlas", "chat-atlas"), BOT("Scribe", "chat-scribe")],
        { description: null, changedAt: minutesAgo(10) },
      ),
      skillAt(
        "beta-skill",
        [BOT("Atlas", "chat-atlas"), TASK("Build", "task-build")],
        { description: null, changedAt: minutesAgo(10) },
      ),
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await findListRow("alpha-skill");

    expect(levelPill("All", 2)).toBeTruthy();
    expect(levelPill("Bots", 2)).toBeTruthy();
    expect(levelPill("Tasks", 1)).toBeTruthy();

    await user.click(levelPill("Bots", 2));
    expect(groupedRows(["alpha-skill", "beta-skill"])).toEqual([
      "Atlas",
      "alpha-skill",
      "beta-skill",
      "Scribe",
      "alpha-skill",
    ]);

    await user.click(levelPill("Tasks", 1));
    expect(groupedRows(["alpha-skill", "beta-skill"])).toEqual([
      "Build",
      "beta-skill",
    ]);
  });
});

describe("what marks a row", () => {
  it("marks a skill used instead of another as Not in use, muted but still openable, and leaves the other unmarked", async () => {
    const shell = new SkillStoreShell();
    const used = skillAt("review", [{ kind: "environment" }], {
      description: "Current copy",
      changedAt: minutesAgo(10),
    });
    const overridden = listedSkill({
      skillId: "review-old",
      owner: { kind: "team", name: "Elsewhere" },
      inUse: {
        version: "review-old-v1",
        name: "review",
        description: "Displaced copy",
        places: [{ kind: "all_users" }],
        changedAt: minutesAgo(10),
        usedInstead: "review",
      },
    });
    shell.skills = [used, overridden];
    shell.addVersion(
      "review-old-v1",
      {
        "SKILL.md":
          "# Displaced instructions\n\nPreview unique: review-old-v1 text.",
      },
      {},
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const rows = await screen.findAllByRole("button", { name: /^review/ });

    expect(rows).toHaveLength(2);
    const currentRow = rows.find(
      (row) => within(row).queryByText("Current copy") !== null,
    );
    const overriddenRow = rows.find(
      (row) => within(row).queryByText("Displaced copy") !== null,
    );
    if (currentRow === undefined || overriddenRow === undefined)
      throw new Error("could not identify the two skill rows");
    expect(within(currentRow).queryByText("Not in use")).toBeNull();
    expect(within(overriddenRow).getByText("Not in use")).toBeTruthy();
    expect(within(overriddenRow).getByText("review").className).toContain(
      "text-muted-foreground",
    );

    await user.click(within(overriddenRow).getByText("Not in use"));
    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByText("Preview unique: review-old-v1 text."),
    ).toBeTruthy();
  });

  it("marks a frozen skill with a lock", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      {
        ...skillAt("frozen-one", [{ kind: "environment" }], {
          description: null,
          changedAt: minutesAgo(10),
        }),
        frozen: true,
      },
      skillAt("loose-one", [{ kind: "environment" }], {
        description: null,
        changedAt: minutesAgo(10),
      }),
    ];
    mountSkillsPage(shell, "team", "admin");

    const frozen = await screen.findByRole("button", { name: /^frozen-one/ });
    const loose = screen.getByRole("button", { name: /^loose-one/ });

    expect(within(frozen).getByLabelText("Frozen")).toBeTruthy();
    expect(within(loose).queryByLabelText("Frozen")).toBeNull();
  });
});

describe("the Needs approval strip", () => {
  it("lists one line per waiting change, longest-waiting first, with who asked and how long ago", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      {
        ...skillAt("alpha", [{ kind: "environment" }], {
          description: null,
          changedAt: minutesAgo(10),
        }),
        waiting: [
          waitingChange({
            version: "w-a",
            by: { person: null, bot: { name: "Scribe" } },
            at: minutesAgo(5),
          }),
        ],
      },
      {
        ...skillAt("beta", [{ kind: "environment" }], {
          description: null,
          changedAt: minutesAgo(10),
        }),
        waiting: [
          waitingChange({
            version: "w-b",
            by: { person: "Dana", bot: null },
            at: minutesAgo(3 * 60),
          }),
        ],
      },
      {
        ...skillAt("gamma", [{ kind: "environment" }], {
          description: null,
          changedAt: minutesAgo(10),
        }),
        waiting: [
          waitingChange({
            version: "w-c",
            by: { person: null, bot: { name: null } },
            at: minutesAgo(60),
          }),
        ],
      },
      {
        ...skillAt("delta", [{ kind: "environment" }], {
          description: null,
          changedAt: minutesAgo(10),
        }),
        waiting: [
          waitingChange({
            version: "w-d",
            by: { person: null, bot: null },
            at: minutesAgo(2),
          }),
        ],
      },
    ];
    mountSkillsPage(shell, "team", "admin");

    const strip = await screen.findByRole("region", { name: "Needs approval" });

    expect(strip.textContent).toMatch(/^Needs approval4 waiting/);
    expect(strip.textContent).toMatch(
      /beta.*Dana · 3h.*gamma.*A bot · 1h.*alpha.*Scribe · 5m.*delta.*Someone · 2m/s,
    );
  });

  it("opens the skill from its name on a line", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      {
        ...skillAt("alpha", [{ kind: "environment" }], {
          description: null,
          changedAt: minutesAgo(10),
        }),
        waiting: [waitingChange({ version: "w-a" })],
      },
    ];
    shell.addVersion("alpha-v1", { "SKILL.md": "# Alpha\n" }, {});
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const strip = await screen.findByRole("region", { name: "Needs approval" });
    await user.click(within(strip).getByRole("button", { name: "alpha" }));

    expect(await screen.findByRole("dialog", { name: "alpha" })).toBeTruthy();
  });

  it("draws a new skill that only waits as a line whose name opens nothing, with no row", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      {
        skillId: "brand-new",
        owner: { kind: "team", name: "Acme" },
        frozen: true,
        reviewer: true,
        shared: null,
        inUse: null,
        waiting: [waitingChange({ version: "w-new", name: "brand-new" })],
      },
    ];
    shell.addVersion("w-new", { "SKILL.md": "# Brand new\n" }, {});
    mountSkillsPage(shell, "team", "admin");

    const strip = await screen.findByRole("region", { name: "Needs approval" });

    expect(within(strip).getByText("brand-new")).toBeTruthy();
    expect(
      within(strip).queryByRole("button", { name: "brand-new" }),
    ).toBeNull();
    expect(screen.getByText("No skills yet.")).toBeTruthy();
    expect(within(strip).getByRole("button", { name: "Review" })).toBeTruthy();
  });
});

describe("the page's tabs", () => {
  it("opens on Skills, and counts the skills and the deleted", async () => {
    const shell = mixedShell();
    shell.deleted = [
      {
        skillId: "gone-1",
        name: "gone-1",
        deleted: {
          version: "g1",
          by: { person: "Dana", bot: null },
          at: minutesAgo(60),
        },
        restore: "g1-v1",
      },
      {
        skillId: "gone-2",
        name: "gone-2",
        deleted: {
          version: "g2",
          by: { person: "Dana", bot: null },
          at: minutesAgo(90),
        },
        restore: null,
      },
    ];
    mountSkillsPage(shell, "team", "admin");

    await waitFor(() => {
      pageTab("Skills", 6);
      pageTab("Deleted", 2);
    });
    expect(pageTab("Skills", 6).getAttribute("aria-selected")).toBe("true");
  });

  it("shows no number on Skills or Deleted at zero, and one where there is something", async () => {
    const empty = new SkillStoreShell();
    mountSkillsPage(empty, "team", "admin");
    const user = userEvent.setup();

    await screen.findByText("No skills yet.");
    await waitFor(() => {
      expect(empty.callsTo("deleted")).toHaveLength(1);
    });
    await user.click(pageTab("Deleted", 0));
    await screen.findByText("Nothing deleted.");

    pageTab("Skills", 0);
    pageTab("Deleted", 0);
  });

  it("counts a new skill that only waits in no tab, because it has no row", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      {
        skillId: "brand-new",
        owner: { kind: "team", name: "Acme" },
        frozen: true,
        reviewer: true,
        shared: null,
        inUse: null,
        waiting: [waitingChange({ version: "w-new" })],
      },
    ];
    mountSkillsPage(shell, "team", "admin");

    await screen.findByRole("region", { name: "Needs approval" });
    expect(screen.getAllByRole("tab")[0].textContent).toBe("Skills");
  });
});
