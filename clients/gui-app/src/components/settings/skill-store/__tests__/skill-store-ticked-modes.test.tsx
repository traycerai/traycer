import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEAM_OWNER } from "./skill-list-world";
import { writableRepository } from "./skill-repository-world";
import {
  ENVIRONMENT_ID,
  SkillStoreShell,
  findListRow,
  findNotice,
  labeledModeSelectOf,
  listedSkill,
  mountSkillsPage,
  unmountSkillsPage,
  waitingChange,
  type ShellAnswer,
} from "./skill-store-test-support";
import {
  DEPLOY,
  isTicked,
  noDialogIsOpen,
  press,
  shellOfEveryKind,
  tick,
} from "./skill-store-row-controls-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

const REFUSED: ShellAnswer = { status: 500, body: { code: "internal_error" } };
const STALE: ShellAnswer = { status: 409, body: { outcome: "stale" } };

/** Answers the writes on `skillIds` with `answer`, and makes the others. */
function answeringWith(
  shell: SkillStoreShell,
  skillIds: readonly string[],
  answer: ShellAnswer,
): void {
  const { onWrite } = shell;
  shell.onWrite = (operation) =>
    skillIds.includes(String(operation.skillId)) ? answer : onWrite(operation);
}

async function modesOffered(user: UserEvent): Promise<string[]> {
  await press(user, "Set mode");
  return within(await screen.findByRole("menu"))
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
}

async function setMode(user: UserEvent, mode: RegExp): Promise<void> {
  await press(user, "Set mode");
  await user.click(await screen.findByRole("menuitem", { name: mode }));
}

describe("the skills that are ticked", () => {
  it("are offered each mode with how many of them take it, and only those are set", async () => {
    const shell = shellOfEveryKind();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await tick(user, "notes", "checks", "deploy", "traycer-review");
    await waitFor(() => {
      expect(shell.callsTo("repository/list").length).toBeGreaterThan(0);
    });

    expect(await modesOffered(user)).toEqual([
      "Supervised2 of 4",
      "Self-evolving2 of 4",
      "Auto-update2 of 4",
      "Auto-update, agents open PRs1 of 4",
      "Frozen3 of 4",
    ]);
    await user.click(screen.getByRole("menuitem", { name: /^Frozen/ }));

    await findNotice("Set 3 skills to Frozen.");
    expect(
      shell
        .writes()
        .map(({ skillId }) => skillId)
        .toSorted(),
    ).toEqual(["checks", "deploy", "notes"]);
    expect(shell.skills.map(({ mode }) => mode)).toEqual([
      "frozen",
      "frozen",
      "frozen",
    ]);
    expect(screen.queryByText(/selected$/)).toBeNull();
  });

  it("are asked about before Auto-update replaces the edits made here, by the name of each that has some", async () => {
    const shell = shellOfEveryKind();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await tick(user, "checks", "deploy");
    await setMode(user, /^Auto-update$/);
    const title = "Replace your team's edits?";
    const question = await screen.findByRole("dialog", { name: title });
    expect(
      within(question).getByText(
        /^checks goes back to the version on GitHub\./,
      ),
    ).toBeTruthy();

    await user.click(within(question).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(noDialogIsOpen()).toBe(true));
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Set mode" }),
    );
    expect(shell.writes()).toEqual([]);

    await setMode(user, /^Auto-update$/);
    await user.click(
      within(await screen.findByRole("dialog", { name: title })).getByRole(
        "button",
        { name: "Replace" },
      ),
    );

    // The other one is on Auto-update already.
    await findNotice("Set 1 skill to Auto-update.");
    expect(shell.writes()).toMatchObject([
      { kind: "set_mode", skillId: "checks", mode: "auto_update" },
    ]);
    expect(noDialogIsOpen()).toBe(true);
  });

  it("are offered pull requests in a team's repository on Personal's page too", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [{ ...DEPLOY, owner: TEAM_OWNER }];
    shell.repositories = [
      { ...writableRepository(), skills: [{ skillId: "deploy" }] },
    ];
    mountSkillsPage(shell, "personal", "owner");
    shell.environmentId = null;
    const user = userEvent.setup();
    await tick(user, "deploy");

    await waitFor(() => {
      expect(
        shell.callsTo("repository/list").map(({ body }) => body.caller),
      ).toContainEqual(
        expect.objectContaining({ environmentId: ENVIRONMENT_ID }),
      );
    });
    expect(await modesOffered(user)).toContain("Auto-update, agents open PRs");
  });

  it.each([
    {
      does: "puts a change that waits in use",
      from: "supervised",
      to: "Self-evolving",
      title: "Use the waiting changes?",
      says: /^A change waits on held\./,
    },
    {
      does: "takes a change in use out of it",
      from: "self_evolving",
      to: "Supervised",
      title: "Stop using the latest changes?",
      says: /^Agents use a change to held that nobody has approved yet\./,
    },
  ] as const)(
    "are asked about before a mode $does, by the name of each it does so to",
    async ({ from, to, title, says }) => {
      const shell = new SkillStoreShell();
      shell.skills = [
        listedSkill({ skillId: "notes", mode: from }),
        listedSkill({
          skillId: "held",
          mode: from,
          waiting: [waitingChange({ version: "held-w1" })],
        }),
      ];
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      await tick(user, "notes", "held");

      await setMode(user, new RegExp(`^${to}$`));
      const question = await screen.findByRole("dialog", { name: title });
      expect(within(question).getByText(says)).toBeTruthy();
      expect(shell.writes()).toEqual([]);
      await user.click(within(question).getByRole("button", { name: to }));

      await findNotice(`Set 2 skills to ${to}.`);
      expect(noDialogIsOpen()).toBe(true);
    },
  );

  it("are turned on or off where they are Traycer's", async () => {
    const shell = shellOfEveryKind();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await tick(user, "notes", "traycer-review", "traycer-debate");

    expect(screen.getByRole("button", { name: "Turn off 1" })).toBeTruthy();
    await press(user, "Turn on 1");

    await findNotice("Turned on 1 skill.");
    expect(shell.traycerSkills.map(({ off }) => off)).toEqual([null, null]);
    await tick(user, "traycer-review", "traycer-debate");
    expect(screen.queryByRole("button", { name: /^Turn on/ })).toBeNull();
    await press(user, "Turn off");
    await findNotice("Turned off 2 skills.");
  });

  it.each([
    {
      did: "their mode is set",
      ticked: ["notes", "checks"],
      act: (user: UserEvent) => setMode(user, /^Frozen/),
      notice: "Set 2 skills to Frozen.",
    },
    {
      did: "they are turned off",
      ticked: ["traycer-review"],
      act: (user: UserEvent) => press(user, "Turn off"),
      notice: "Turned off 1 skill.",
    },
  ])(
    "hand the keyboard to the box over the table once $did",
    async ({ ticked, act, notice }) => {
      mountSkillsPage(shellOfEveryKind(), "team", "admin");
      const user = userEvent.setup();
      await tick(user, ...ticked);

      await act(user);

      await findNotice(notice);
      await waitFor(() => {
        expect(document.activeElement).toBe(
          screen.getByRole("checkbox", { name: "Select all skills shown" }),
        );
      });
    },
  );
});

describe("a change of the ticked skills that was not made to all", () => {
  it.each([
    {
      what: "one is refused",
      refused: ["checks"],
      answer: REFUSED,
      notice:
        "Set 1 skill to Frozen. 1 changed meanwhile or couldn't be saved.",
      stayTicked: ["checks"],
    },
    {
      what: "one changed meanwhile",
      refused: ["checks"],
      answer: STALE,
      notice:
        "Set 1 skill to Frozen. 1 changed meanwhile or couldn't be saved.",
      stayTicked: ["checks"],
    },
    {
      what: "all are refused",
      refused: ["notes", "checks"],
      answer: REFUSED,
      notice: "Couldn't set the mode of these skills.",
      stayTicked: ["notes", "checks"],
    },
    {
      what: "all changed meanwhile",
      refused: ["notes", "checks"],
      answer: STALE,
      notice: "This changed while you were looking.",
      stayTicked: ["notes", "checks"],
    },
  ])(
    "says so where $what, and keeps the ticks of those that were not set",
    async ({ refused, answer, notice, stayTicked }) => {
      const shell = shellOfEveryKind();
      answeringWith(shell, refused, answer);
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      await tick(user, "notes", "checks");

      await setMode(user, /^Frozen/);

      await findNotice(notice);
      expect(["notes", "checks"].filter(isTicked)).toEqual(stayTicked);
      expect(
        labeledModeSelectOf(await findListRow("checks"), "Mode of checks")
          .textContent,
      ).toBe("Supervised");
    },
  );
});
