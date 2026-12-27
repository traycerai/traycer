import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  EVERYWHERE,
  TEAM_OWNER,
  WHOLE_ENVIRONMENT,
  skillOn,
} from "./skill-list-world";
import {
  branchSkillSource,
  importedSkill,
} from "./skill-repository-import-test-support";
import {
  browseReleaseBot,
  mountBesideReleaseBot,
  shellWithReleaseBot,
} from "./skill-bot-table-test-support";
import {
  SkillStoreShell,
  answered,
  binOf,
  findListRow,
  findNotice,
  listedSkill,
  mountSkillsPage,
  querySelectionBar,
  selectionBar,
  tooltipOf,
  turnable,
  unmountSkillsPage,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

const WHY_HELD = "Unavailable while a change waits for approval.";

function shellWith(...skills: SkillStoreShell["skills"]): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = skills;
  return shell;
}

async function tick(user: UserEvent, ...names: string[]): Promise<void> {
  for (const name of names)
    await user.click(
      await screen.findByRole("checkbox", { name: `Select ${name}` }),
    );
}

function inBar(name: string | RegExp): HTMLElement {
  return within(selectionBar()).getByRole("button", { name });
}

function boxOverTable(): HTMLElement {
  return screen.getByRole("checkbox", { name: "Select all skills shown" });
}

/** The question a deletion or a mode asks before it is made. */
function question(): Promise<HTMLElement> {
  return screen.findByRole("dialog");
}

describe("what a deletion says it reaches", () => {
  it.each([
    { state: "on", on: true },
    { state: "off", on: false },
  ])(
    "offers a member only to ask for it, on a skill that is $state",
    async ({ on }) => {
      const shell = shellWith({
        ...turnable(listedSkill({ skillId: "notes", mode: "supervised" }), on),
        reviewer: false,
      });
      shell.reviewer = false;
      mountSkillsPage(shell, "team", "editor");
      const user = userEvent.setup();

      await user.click(binOf(await findListRow("notes"), "notes"));

      const asked = within(await question());
      expect(asked.getByRole("button", { name: "Ask to delete" })).toBeTruthy();
      // Nothing is said of agents that use a skill no agent is given.
      expect(asked.queryByText(/Agents/) !== null).toBe(on);
    },
  );

  it.each([
    {
      several: false,
      said: "wherever they get it, not only Release bot",
    },
    {
      several: true,
      said: "wherever they get them, not only Release bot",
    },
  ])(
    "says in a bot's list that an inherited skill goes wherever others get it, several: $several",
    async ({ several, said }) => {
      const shell = shellWithReleaseBot();
      shell.skills = [
        skillOn(TEAM_OWNER, "alpha", [WHOLE_ENVIRONMENT]),
        skillOn(TEAM_OWNER, "beta", [WHOLE_ENVIRONMENT]),
      ];
      const user = mountBesideReleaseBot(shell, "admin");
      await findListRow("alpha");
      await browseReleaseBot(user, "Acme");
      const row = await findListRow("alpha");

      if (several) {
        await tick(user, "alpha", "beta");
        await user.click(inBar("Delete"));
      } else await user.click(binOf(row, "alpha"));

      expect(
        within(await question()).getByText((words) => words.includes(said)),
      ).toBeTruthy();
    },
  );
});

describe("a member's deletion in Personal of what a team gives everyone", () => {
  it("says it is deleted there, and that an admin decides for the rest", async () => {
    const shell = shellWith({
      ...skillOn(TEAM_OWNER, "notes", [EVERYWHERE]),
      reviewer: false,
    });
    shell.reviewer = false;
    shell.onWrite = () =>
      answered({ outcome: "live_here", skillId: "notes", version: "v2" });
    mountSkillsPage(shell, "personal", "owner");
    const user = userEvent.setup();
    await user.click(binOf(await findListRow("notes"), "notes"));

    await user.click(
      within(await question()).getByRole("button", { name: "Delete" }),
    );

    expect(
      await findNotice(
        "Deleted in your Personal. An admin decides for the rest.",
      ),
    ).toBeTruthy();
  });
});

describe("a skill on which something waits that the person may not see", () => {
  const HELD = listedSkill({ skillId: "held", moreWaits: true });

  it("has its bin greyed, saying so", async () => {
    mountSkillsPage(shellWith(HELD), "team", "admin");

    const bin = binOf(await findListRow("held"), "held");

    expect(bin.getAttribute("aria-disabled")).toBe("true");
    expect(await tooltipOf(bin)).toBe(WHY_HELD);
  });

  it("is left out of a deletion of several, and alone greys it", async () => {
    mountSkillsPage(
      shellWith(HELD, listedSkill({ skillId: "free" })),
      "team",
      "admin",
    );
    const user = userEvent.setup();
    await tick(user, "held", "free");
    expect(inBar("Delete 1")).toBeTruthy();

    await tick(user, "free");

    const remove = inBar("Delete");
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    expect(await tooltipOf(remove)).toBe(WHY_HELD);
  });
});

describe("Set mode for several", () => {
  it("changes and counts only those on another mode, and greys the one they all have", async () => {
    const shell = shellWith(
      listedSkill({ skillId: "watched", mode: "supervised" }),
      listedSkill({ skillId: "cold", mode: "frozen" }),
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const offered = async (): Promise<HTMLElement[]> => {
      await user.click(inBar("Set mode"));
      return within(await screen.findByRole("menu")).getAllByRole("menuitem");
    };
    const item = (items: HTMLElement[], label: string) => {
      const found = items.find((each) => each.textContent.startsWith(label));
      if (found === undefined) throw new Error(`no ${label} is offered`);
      return found;
    };

    await tick(user, "cold");
    expect(item(await offered(), "Frozen").getAttribute("aria-disabled")).toBe(
      "true",
    );
    await user.keyboard("{Escape}");
    await tick(user, "watched");
    await user.click(item(await offered(), "Frozen"));

    await findNotice("Set 1 skill to Frozen.");
    expect(shell.writes()).toMatchObject([
      { kind: "set_mode", skillId: "watched", mode: "frozen" },
    ]);
    expect(shell.writes()).toHaveLength(1);
  });
});

describe("the keyboard after something was done to several", () => {
  it("is on the box over the table once they are deleted", async () => {
    mountSkillsPage(
      shellWith(
        listedSkill({ skillId: "notes" }),
        listedSkill({ skillId: "checks" }),
      ),
      "team",
      "admin",
    );
    const user = userEvent.setup();
    await tick(user, "notes", "checks");
    await user.click(inBar("Delete"));

    await user.click(
      within(await question()).getByRole("button", { name: "Delete" }),
    );

    await waitFor(() => expect(querySelectionBar()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(boxOverTable()));
  });

  it("is on the box over the table once their mode is set after its question", async () => {
    mountSkillsPage(
      shellWith(
        importedSkill({
          skillId: "checks",
          name: "checks",
          version: "checks-v2",
          mode: "supervised",
          customized: true,
          source: branchSkillSource("checks-v1"),
          waiting: [],
        }),
      ),
      "team",
      "admin",
    );
    const user = userEvent.setup();
    await tick(user, "checks");
    await user.click(inBar("Set mode"));
    await user.click(
      await screen.findByRole("menuitem", { name: /^Auto-update/ }),
    );

    await user.click(
      within(await question()).getByRole("button", { name: "Replace" }),
    );

    await waitFor(() => expect(querySelectionBar()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(boxOverTable()));
  });
});
