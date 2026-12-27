import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { consumeSettingsEscape } from "@/components/settings/settings-escape-consumers";
import {
  branchSkillSource,
  importedSkill,
} from "./skill-repository-import-test-support";
import {
  ACME_OWNER,
  EVERYWHERE,
  PERSONAL_OWNER,
  TEAM_OWNER,
  WHOLE_ENVIRONMENT,
  skillOn,
  skillWithCopy,
} from "./skill-list-world";
import { writableRepository } from "./skill-repository-world";
import { groupBy, heading, searchBox } from "./skill-store-list-test-support";
import {
  ENVIRONMENT_ID,
  SkillStoreShell,
  UNAVAILABLE_WHILE_WAITING,
  binOf,
  chooseMode,
  findListRow,
  findNotice,
  labeledModeSelectOf,
  listedSkill,
  mountSkillsPage,
  tooltipOf,
  traycerSkill,
  unmountSkillsPage,
  waitingChange,
  minutesAgo,
  type ListedSkill,
  type ShellAnswer,
  querySelectionBar,
  selectionBar,
  turnable,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

/** Made here, on Self-evolving. */
const NOTES = listedSkill({ skillId: "notes" });
/** Imported from a branch and edited here since, on Supervised. */
const CHECKS = importedSkill({
  skillId: "checks",
  name: "checks",
  version: "checks-v2",
  mode: "supervised",
  customized: true,
  source: branchSkillSource("checks-v1"),
  waiting: [],
});
/** Of the followed repository, in which Traycer may raise pull requests. */
const DEPLOY = listedSkill({
  skillId: "deploy",
  mode: "auto_update",
  source: { kind: "repo", label: "acme/skills", home: "git" },
});

const REFUSED: ShellAnswer = { status: 500, body: { code: "internal_error" } };
const STALE: ShellAnswer = { status: 409, body: { outcome: "stale" } };

/** What the store holds once `operation` is made. */
function afterWrite(
  skills: readonly ListedSkill[],
  operation: Record<string, unknown>,
): ListedSkill[] {
  const { kind, skillId, mode } = operation;
  if (kind === "delete")
    return skills.filter((skill) => skill.skillId !== skillId);
  if (mode !== "frozen" && mode !== "auto_update") return [...skills];
  return skills.map((skill) =>
    skill.skillId === skillId ? { ...skill, mode, customized: false } : skill,
  );
}

/** One skill of each kind: made here, imported, followed, and Traycer's, one on and one off. */
function shellOfEveryKind(): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [NOTES, CHECKS, DEPLOY];
  shell.traycerSkills = [
    traycerSkill({ name: "traycer-review" }),
    traycerSkill({ name: "traycer-debate", off: { by: "Dana", at: 1 } }),
  ];
  shell.repositories = [
    { ...writableRepository(), skills: [{ skillId: "deploy" }] },
  ];
  const answerWrite = shell.onWrite;
  shell.onWrite = (operation) => {
    shell.skills = afterWrite(shell.skills, operation);
    return answerWrite(operation);
  };
  return shell;
}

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

function noDialogIsOpen(): boolean {
  return screen.queryByRole("dialog") === null;
}

function switchOf(row: HTMLElement, name: string): HTMLElement {
  return within(row).getByRole("switch", { name });
}

describe("a skill's controls in its row", () => {
  // Not the mode, whose list gives it the keyboard back whatever the row does.
  it.each<{
    readonly control: string;
    readonly skill: string;
    readonly of: (row: HTMLElement) => HTMLElement;
  }>([
    {
      control: "box",
      skill: "notes",
      of: (row) => within(row).getByRole("checkbox", { name: "Select notes" }),
    },
    {
      control: "switch",
      skill: "traycer-review",
      of: (row) => switchOf(row, "traycer-review"),
    },
    { control: "bin", skill: "notes", of: (row) => binOf(row, "notes") },
  ])(
    "keep the keyboard on a pressed $control, which is not handed to the name",
    async ({ control: kind, skill, of }) => {
      mountSkillsPage(shellOfEveryKind(), "team", "admin");
      const user = userEvent.setup();
      const control = of(await findListRow(skill));

      await user.click(control);
      // The bin's question opens over the row.
      if (kind === "bin") await user.keyboard("{Escape}");

      await waitFor(() => expect(noDialogIsOpen()).toBe(true));
      await waitFor(() => expect(document.activeElement).toBe(control));
    },
  );

  it("set its mode without opening it", async () => {
    const shell = shellOfEveryKind();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const row = await findListRow("notes");

    await chooseMode(user, row, "Mode of notes", "Frozen");

    await findNotice("Set to Frozen.");
    expect(labeledModeSelectOf(row, "Mode of notes").textContent).toBe(
      "Frozen",
    );
    expect(noDialogIsOpen()).toBe(true);
    expect(shell.writes()).toEqual([
      {
        kind: "set_mode",
        skillId: "notes",
        mode: "frozen",
        reason: "Set to Frozen",
      },
    ]);
  });

  it("open it for a press beside its mode, in the mode's own cell", async () => {
    mountSkillsPage(shellOfEveryKind(), "team", "admin");
    const user = userEvent.setup();
    const row = await findListRow("notes");
    const cell = labeledModeSelectOf(row, "Mode of notes").closest(
      "[role=cell]",
    );
    if (cell === null) throw new Error("the mode stands in a cell");

    await user.click(cell);

    expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
  });

  it("ask before Auto-update replaces the edits made here, and Cancel gives the keyboard back to the mode", async () => {
    const shell = shellOfEveryKind();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const row = await findListRow("checks");

    await chooseMode(user, row, "Mode of checks", "Auto-update");
    const question = await screen.findByRole("dialog", {
      name: "Replace your team's edits?",
    });
    await user.click(within(question).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(noDialogIsOpen()).toBe(true));
    expect(document.activeElement).toBe(
      labeledModeSelectOf(row, "Mode of checks"),
    );
    expect(shell.writes()).toEqual([]);
  });

  it.each([
    { kind: "made here", name: "notes" },
    { kind: "imported", name: "checks" },
  ])(
    "delete one $kind once asked, and the keyboard goes to the open tab",
    async ({ name }) => {
      const shell = shellOfEveryKind();
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const row = await findListRow(name);
      expect(await tooltipOf(binOf(row, name))).toBe("Delete");

      await user.click(binOf(row, name));
      const question = await screen.findByRole("dialog");
      expect(within(question).getByText(`Delete ${name}?`)).toBeTruthy();
      await user.click(
        within(question).getByRole("button", { name: "Delete" }),
      );

      await findNotice("Deleted");
      await waitFor(() => {
        expect(screen.queryByRole("button", { name })).toBeNull();
        expect(document.activeElement).toBe(
          screen.getByRole("tab", { name: /^Shared/ }),
        );
      });
      expect(noDialogIsOpen()).toBe(true);
      expect(shell.writes()).toMatchObject([{ kind: "delete", skillId: name }]);
    },
  );

  it("keep the bin of a followed one off and say why, while its switch turns it off", async () => {
    const shell = shellOfEveryKind();
    shell.skills = [NOTES, CHECKS, turnable(DEPLOY, true)];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const row = await findListRow("deploy");

    expect(await tooltipOf(binOf(row, "deploy"))).toBe(
      "Comes from acme/skills. Turn it off here, or delete it there.",
    );
    await user.click(binOf(row, "deploy"));
    expect(noDialogIsOpen()).toBe(true);
    await user.click(switchOf(row, "deploy"));

    await waitFor(() => {
      expect(switchOf(row, "deploy").getAttribute("aria-checked")).toBe(
        "false",
      );
    });
    expect(shell.writes()).toMatchObject([
      { kind: "turn", skillId: "deploy", on: false },
    ]);
  });

  it("turn one of Traycer's off, and leave it in the list; its bin is off and says why", async () => {
    const shell = shellOfEveryKind();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const row = await findListRow("traycer-review");
    const onOff = switchOf(row, "traycer-review");
    expect(await tooltipOf(onOff)).toBe("On. Agents use it.");
    expect(await tooltipOf(binOf(row, "traycer-review"))).toBe(
      "Comes with Traycer. Turn it off instead.",
    );
    await user.click(binOf(row, "traycer-review"));
    expect(noDialogIsOpen()).toBe(true);

    await user.click(onOff);

    await waitFor(() => {
      expect(shell.traycerSkills[0].off).not.toBeNull();
      expect(within(row).queryByTestId("pending-spinner")).toBeNull();
    });
    expect(await tooltipOf(onOff)).toBe("Off. Me turned it off.");
    expect(await findListRow("traycer-review")).toBe(row);
    expect(noDialogIsOpen()).toBe(true);
  });
});

function box(name: string): HTMLElement {
  return screen.getByRole("checkbox", { name: `Select ${name}` });
}

function isTicked(name: string): boolean {
  return box(name).getAttribute("aria-checked") === "true";
}

async function tick(user: UserEvent, ...names: string[]): Promise<void> {
  await findListRow(names[0]);
  for (const name of names) await user.click(box(name));
}

function press(user: UserEvent, name: string): Promise<void> {
  return user.click(screen.getByRole("button", { name }));
}

/** "Set mode"'s entries, each with how many of the ticked skills it takes when not all. */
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
  it("are counted in a bar after the table, under heads that stay, and none is opened", async () => {
    mountSkillsPage(shellOfEveryKind(), "team", "admin");
    const user = userEvent.setup();
    await tick(user, "notes", "deploy");

    expect(within(selectionBar()).getByText("2 selected")).toBeTruthy();
    // Not in the table, so that no row moves for it.
    expect(
      screen
        .getByRole("table", { name: "Skills" })
        .compareDocumentPosition(selectionBar()),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getByRole("button", { name: "Mode" })).toBeTruthy();
    expect(noDialogIsOpen()).toBe(true);

    await user.click(screen.getByRole("checkbox", { name: "Clear selection" }));
    expect(querySelectionBar()).toBeNull();

    await user.click(
      screen.getByRole("checkbox", { name: "Select all skills shown" }),
    );
    expect(screen.getByText("5 selected")).toBeTruthy();
  });

  it.each<{ way: string; takeOff: (user: UserEvent) => Promise<void> }>([
    {
      way: "Clear",
      takeOff: (user) =>
        user.click(
          within(selectionBar()).getByRole("button", { name: "Clear" }),
        ),
    },
    { way: "Escape", takeOff: (user) => user.keyboard("{Escape}") },
    {
      way: "the box over the table",
      takeOff: (user) =>
        user.click(screen.getByRole("checkbox", { name: "Clear selection" })),
    },
  ])(
    "lose every tick to $way, which leaves the keyboard on the box over the table",
    async ({ takeOff }) => {
      mountSkillsPage(shellOfEveryKind(), "team", "admin");
      const user = userEvent.setup();
      await tick(user, "notes", "deploy");

      await takeOff(user);

      expect(querySelectionBar()).toBeNull();
      expect([isTicked("notes"), isTicked("deploy")]).toEqual([false, false]);
      expect(document.activeElement).toBe(
        screen.getByRole("checkbox", { name: "Select all skills shown" }),
      );
    },
  );

  it("leave the keyboard on the box of the last row that is unticked by hand", async () => {
    mountSkillsPage(shellOfEveryKind(), "team", "admin");
    const user = userEvent.setup();
    await tick(user, "notes");

    await user.keyboard(" ");

    expect(querySelectionBar()).toBeNull();
    expect(document.activeElement).toBe(box("notes"));
  });

  it("take the Escape that would close the Settings window while the keyboard is in the table", async () => {
    mountSkillsPage(shellOfEveryKind(), "team", "admin");
    const user = userEvent.setup();
    await findListRow("notes");
    // The window asks this before it closes.
    const taken = (): boolean => {
      let answer = false;
      act(() => {
        answer = consumeSettingsEscape();
      });
      return answer;
    };
    act(() => box("notes").focus());
    expect(taken()).toBe(false);

    await user.keyboard(" ");
    act(() => searchBox().focus());
    expect(taken()).toBe(false);
    expect(isTicked("notes")).toBe(true);
    // With something in the search, it empties that first.
    await user.type(searchBox(), "notes");
    expect(taken()).toBe(true);
    expect(searchBox()).toHaveProperty("value", "");
    expect(taken()).toBe(false);

    act(() => box("notes").focus());
    expect(taken()).toBe(true);
    expect(querySelectionBar()).toBeNull();
  });

  it("leave out what a folded heading hides when all that is shown is selected", async () => {
    mountSkillsPage(shellOfEveryKind(), "team", "admin");
    const user = userEvent.setup();
    await findListRow("deploy");
    await groupBy(user, "Source");
    await user.click(heading("acme/skills"));
    const all = screen.getByRole("checkbox", {
      name: "Select all skills shown",
    });

    await user.click(all);

    expect(screen.getByText("3 selected")).toBeTruthy();
    expect(all.getAttribute("aria-checked")).toBe("true");
    await user.click(heading("acme/skills"));
    await findListRow("deploy");
    expect(isTicked("deploy")).toBe(false);
    expect(all.getAttribute("aria-checked")).toBe("mixed");
  });

  it("leave a member no box on a followed skill, and a viewer none at all", async () => {
    const shell = shellOfEveryKind();
    shell.reviewer = false;
    shell.skills = shell.skills.map((skill) => ({ ...skill, reviewer: false }));
    mountSkillsPage(shell, "team", "editor");
    await findListRow("deploy");
    expect(box("notes")).toBeTruthy();
    expect(
      screen.queryByRole("checkbox", { name: "Select deploy" }),
    ).toBeNull();
    unmountSkillsPage();

    mountSkillsPage(shell, "team", "viewer");
    await findListRow("deploy");
    await waitFor(() => {
      expect(screen.queryByRole("checkbox")).toBeNull();
    });
  });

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

  it("are changed once by two presses in one frame", async () => {
    const shell = shellOfEveryKind();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await tick(user, "notes", "checks");
    await press(user, "Delete");
    const confirm = within(await screen.findByRole("dialog")).getByRole(
      "button",
      { name: "Delete" },
    );

    act(() => {
      confirm.click();
      confirm.click();
    });

    await findNotice("Deleted 2 skills.");
    expect(shell.writes()).toHaveLength(2);
  });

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

  it("are deleted where they can be, once a question that names those is answered", async () => {
    const shell = shellOfEveryKind();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await tick(user, "notes", "checks", "deploy");

    await press(user, "Delete 2");
    const question = await screen.findByRole("dialog", {
      name: "Delete 2 skills?",
    });
    const which = within(question).getByText(/^Agents stop using/).textContent;
    expect(
      ["notes", "checks", "deploy"].filter((name) => which.includes(name)),
    ).toEqual(["notes", "checks"]);
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    expect(shell.writes()).toEqual([]);
    expect(screen.getByText("3 selected")).toBeTruthy();

    await press(user, "Delete 2");
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Delete",
      }),
    );

    await findNotice("Deleted 2 skills.");
    expect(shell.skills).toEqual([DEPLOY]);
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "notes" })).toBeNull();
    });
    expect(isTicked("deploy")).toBe(false);
    expect(noDialogIsOpen()).toBe(true);
  });

  it("says that a team's among them, in Personal, goes for everyone in the team", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      skillOn(PERSONAL_OWNER, "notes", [WHOLE_ENVIRONMENT]),
      skillOn(TEAM_OWNER, "handover", [EVERYWHERE]),
    ];
    mountSkillsPage(shell, "personal", "owner");
    const user = userEvent.setup();
    await tick(user, "notes", "handover");

    await press(user, "Delete");

    expect(
      within(
        await screen.findByRole("dialog", { name: "Delete 2 skills?" }),
      ).getByText(/^Agents stop using/).textContent,
    ).toMatch(/ handover goes for everyone in traycerai\. /);
  });

  it("says so beside one that an admin of another team decides on, whose name it leaves out of that", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      skillOn(TEAM_OWNER, "handover", [EVERYWHERE]),
      {
        // Changed before "handover", so that the list and the sentence name it second.
        ...skillWithCopy(ACME_OWNER, "releases", {
          places: [EVERYWHERE],
          changedAt: minutesAgo(20),
        }),
        reviewer: false,
      },
    ];
    mountSkillsPage(shell, "personal", "owner");
    const user = userEvent.setup();
    await tick(user, "handover", "releases");

    await press(user, "Delete");

    expect(
      within(
        await screen.findByRole("dialog", { name: "Delete 2 skills?" }),
      ).getByText(/^Agents stop using/).textContent,
    ).toBe(
      "Agents stop using handover and releases. handover goes for everyone in traycerai. Where an admin has to approve first, one is asked.",
    );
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

  it.each([
    {
      of: "Traycer's",
      ticked: ["traycer-review", "traycer-debate"],
      why: "Traycer's skills can be turned off, not deleted.",
    },
    {
      of: "a followed repository's",
      ticked: ["deploy"],
      why: "Delete them in their repository, or stop following it.",
    },
    {
      of: "those and Traycer's",
      ticked: ["deploy", "traycer-review"],
      why: "None of these can be deleted.",
    },
    {
      of: "one with a change that waits",
      ticked: ["held"],
      why: UNAVAILABLE_WHILE_WAITING,
    },
  ])(
    "cannot be deleted while they are only $of, and Delete says why",
    async ({ ticked, why }) => {
      const shell = shellOfEveryKind();
      shell.skills = [
        ...shell.skills,
        listedSkill({
          skillId: "held",
          waiting: [waitingChange({ version: "held-w1" })],
        }),
      ];
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      await tick(user, ...ticked);
      const bin = screen.getByRole("button", { name: "Delete" });

      expect(await tooltipOf(bin)).toBe(why);
      await user.click(bin);

      expect(noDialogIsOpen()).toBe(true);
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
