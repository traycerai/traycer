import "../../../../../__tests__/test-browser-apis";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { RELEASE_TASK, WHOLE_ENVIRONMENT } from "./skill-list-world";
import { ordinaryChangeSkill } from "./skill-needs-approval-test-support";
import {
  box,
  groupBy,
  openFilter,
  searchBox,
  showsRows,
} from "./skill-store-list-test-support";
import {
  SkillStoreShell,
  answered,
  findListRow,
  findNotice,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  openNeedsApproval,
  selectionBar,
  turnable,
  unmountSkillsPage,
  type ListedSkill,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

/** A skill that can be turned off, on for `places`. */
function skillFor(
  skillId: string,
  places: NonNullable<ListedSkill["inUse"]>["places"],
): ListedSkill {
  const skill = turnable(listedSkill({ skillId }), true);
  if (skill.inUse === null) throw new Error(`${skillId} has no copy`);
  return { ...skill, inUse: { ...skill.inUse, places } };
}

async function tick(user: UserEvent, ...names: string[]): Promise<void> {
  for (const name of names)
    await user.click(
      await screen.findByRole("checkbox", { name: `Select ${name}` }),
    );
}

function isTicked(name: string): boolean {
  return (
    screen
      .getByRole("checkbox", { name: `Select ${name}` })
      .getAttribute("aria-checked") === "true"
  );
}

/** Presses `name` in the bar, and confirms where it asks first. */
async function press(user: UserEvent, name: string): Promise<void> {
  await user.click(within(selectionBar()).getByRole("button", { name }));
  if (name !== "Delete") return;
  const question = await screen.findByRole("dialog");
  await user.click(within(question).getByRole("button", { name: "Delete" }));
}

function readAgain(): void {
  fireEvent(window, new Event("focus"));
}

describe("what is done to several ticked skills", () => {
  it.each([
    { action: "Turn off", kind: "turn" },
    { action: "Delete", kind: "delete" },
  ])(
    "leaves out, at $action, one that somebody gives to others in a list grouped and filtered by who gets it",
    async ({ action, kind }) => {
      const shell = new SkillStoreShell();
      shell.skills = [
        skillFor("alpha", [WHOLE_ENVIRONMENT]),
        skillFor("beta", [WHOLE_ENVIRONMENT]),
      ];
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      await findListRow("alpha");
      await user.click(box(await openFilter(user), "All of Acme"));
      await user.keyboard("{Escape}");
      await groupBy(user, "Who gets it");
      await tick(user, "alpha", "beta");
      expect(within(selectionBar()).getByText("2 selected")).toBeTruthy();

      shell.skills = [shell.skills[0], skillFor("beta", [RELEASE_TASK])];
      readAgain();

      await waitFor(() => {
        expect(within(selectionBar()).getByText("1 selected")).toBeTruthy();
      });
      await press(user, action);
      await waitFor(() => {
        expect(shell.writes()).toMatchObject([{ kind, skillId: "alpha" }]);
      });
      expect(shell.writes()).toHaveLength(1);
    },
  );

  /** The first control of the table that is left, which sorts by the skills' names. */
  function sortsByName(table: string): HTMLElement {
    return within(screen.getByRole("table", { name: table })).getByRole(
      "button",
      { name: "Skill" },
    );
  }

  it("leaves the keyboard in the table after the only one that a search shows is deleted, when no box is left to go back to", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({ skillId: "alpha" }),
      listedSkill({ skillId: "beta" }),
    ];
    const { onWrite } = shell;
    shell.onWrite = (operation) => {
      shell.skills = shell.skills.slice(1);
      return onWrite(operation);
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await findListRow("alpha");
    await user.type(searchBox(), "alpha");
    await tick(user, "alpha");

    await press(user, "Delete");

    await screen.findByText("No skills match.");
    expect(screen.queryByRole("checkbox")).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(sortsByName("Skills")),
    );
  });

  it("leaves the keyboard in Needs approval after the only one that a search shows is approved", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      ordinaryChangeSkill("alpha", "alpha-w1", "Alpha.", minutesAgo(5)),
      ordinaryChangeSkill("beta", "beta-w1", "Beta.", minutesAgo(10)),
    ];
    const { onWrite } = shell;
    shell.onWrite = (operation) => {
      shell.skills = [{ ...shell.skills[0], waiting: [] }, shell.skills[1]];
      return onWrite(operation);
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openNeedsApproval();
    await user.type(
      screen.getByRole("searchbox", { name: "Search changes" }),
      "alpha",
    );
    await tick(user, "alpha");

    await press(user, "Approve");

    await screen.findByText("Nothing matches.");
    await waitFor(() =>
      expect(document.activeElement).toBe(sortsByName("Needs approval")),
    );
  });

  it("are deleted with the versions that were there when the question was asked", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({ skillId: "alpha" }),
      listedSkill({ skillId: "beta" }),
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await tick(user, "alpha", "beta");
    await user.click(
      within(selectionBar()).getByRole("button", { name: "Delete" }),
    );
    const question = await screen.findByRole("dialog");

    // Somebody edits alpha while the question stands, and the list is read.
    shell.skills = [
      listedSkill({
        skillId: "alpha",
        shared: "alpha-v2",
        inUse: {
          version: "alpha-v2",
          name: "alpha",
          description: "Edited meanwhile.",
          places: [WHOLE_ENVIRONMENT],
          changedAt: minutesAgo(1),
        },
      }),
      shell.skills[1],
    ];
    readAgain();
    await screen.findByText("Edited meanwhile.");
    await user.click(within(question).getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(shell.writes()).toHaveLength(2);
    });
    expect(shell.writes()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ skillId: "alpha", base: "alpha-v1" }),
        expect.objectContaining({ skillId: "beta", base: "beta-v1" }),
      ]),
    );
  });

  it("lose the ticks an answer was for, also one that comes while a search hides them, and keep one made meanwhile", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      skillFor("alpha", [WHOLE_ENVIRONMENT]),
      skillFor("beta", [WHOLE_ENVIRONMENT]),
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await tick(user, "alpha");
    const release = shell.hold("write");
    await press(user, "Turn off");
    await waitFor(() => {
      expect(shell.callsTo("write")).toHaveLength(1);
    });

    await user.type(searchBox(), "beta");
    await showsRows("beta");
    await tick(user, "beta");
    release();
    await findNotice("Turned off 1 skill.");
    await user.clear(searchBox());
    await showsRows("alpha", "beta");

    expect([isTicked("alpha"), isTicked("beta")]).toEqual([false, true]);
  });

  it("lose their ticks in Needs approval too, when the answer comes while a search hides them", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      ordinaryChangeSkill("alpha", "alpha-w1", "Alpha.", minutesAgo(60)),
      ordinaryChangeSkill("beta", "beta-w1", "Beta.", minutesAgo(30)),
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openNeedsApproval();
    await tick(user, "alpha");
    const release = shell.hold("write");
    await press(user, "Decline");
    await waitFor(() => {
      expect(shell.callsTo("write")).toHaveLength(1);
    });
    const search = screen.getByRole("searchbox", { name: "Search changes" });

    await user.type(search, "beta");
    await waitFor(() => {
      expect(
        screen.queryByRole("checkbox", { name: "Select alpha" }),
      ).toBeNull();
    });
    release();
    await findNotice("Declined");
    await user.clear(search);

    await waitFor(() => {
      expect(isTicked("alpha")).toBe(false);
    });
  });

  it.each<{
    readonly of: string;
    /** What the store does with each deletion, by the skill. */
    readonly answers: Readonly<Record<string, string>>;
    readonly notice: string;
  }>([
    {
      of: "one that everyone has",
      answers: { alpha: "live_here" },
      notice:
        "Deleted 1 skill in Acme. An admin or editor decides for the rest.",
    },
    {
      of: "five of which one everyone has and two wait whole",
      answers: {
        alpha: "live_here",
        beta: "live",
        gamma: "live",
        delta: "waiting",
        epsilon: "waiting",
      },
      notice:
        "Deleted 3 skills, 1 of them only in Acme. An admin or editor decides for the rest. 2 wait for an admin or editor.",
    },
  ])(
    "say what of a member's deletion an admin still decides on, of $of",
    async ({ answers, notice }) => {
      const shell = new SkillStoreShell();
      shell.reviewer = false;
      shell.skills = Object.keys(answers).map((skillId) =>
        listedSkill({ skillId, reviewer: false }),
      );
      shell.onWrite = (operation) =>
        answered({
          outcome: answers[String(operation.skillId)],
          skillId: String(operation.skillId),
          version: "v2",
        });
      mountSkillsPage(shell, "team", "editor");
      const user = userEvent.setup();
      await findListRow("alpha");
      await user.click(
        screen.getByRole("checkbox", { name: "Select all skills shown" }),
      );

      await press(user, "Delete");

      expect(await findNotice(notice)).toBeTruthy();
    },
  );
});
