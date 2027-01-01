import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it } from "vitest";
import {
  AGENTS_SWITCH,
  PROPOSING,
  newFrom,
  openSources,
  pick,
  pickMore,
  picker,
  pressesSent,
  settingsSent,
  shellWith,
} from "./skill-settings-test-support";
import {
  MAY_BE_MADE,
  NO_REACH,
  SOME_MAY_BE_MADE,
  dismissNotices,
  loseAnswersOnly,
  loseBeforeArrival,
  loseTheFirst,
  saysNotKnown,
} from "./skill-store-lost-answers-test-support";
import { ordinaryChangeSkill } from "./skill-needs-approval-test-support";
import { writableRepository } from "./skill-repository-world";
import {
  SkillStoreShell,
  answered,
  findNotice,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  noticeIsShown,
  openNeedsApproval,
  selectionBar,
  turnable,
  unmountSkillsPage,
  type ListedSkill,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

describe("a change in Sources whose answer is lost", () => {
  it("Check now says the check may have run where the answer is lost, and that it couldn't check where the store refuses it", async () => {
    const shell = shellWith([writableRepository()]);
    shell.onRepositoryCheck = () => ({
      status: 403,
      body: { code: "skill_reviewer_only" },
    });
    shell.failing.set("repository/check", { kind: "no_response" });
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const couldNot = "Couldn't check acme/skills.";

    await pickMore(user, "acme/skills", "Check now");

    const lost = await findNotice(NO_REACH);
    expect(within(lost).getByText("The check may have run.")).toBeTruthy();
    expect(noticeIsShown(couldNot)).toBe(false);
    expect(screen.queryByText("Couldn't check")).toBeNull();
    expect(screen.queryByText("Nothing new")).toBeNull();
    await dismissNotices();
    shell.failing.delete("repository/check");
    await pickMore(user, "acme/skills", "Check now");

    expect(await findNotice(couldNot)).toBeTruthy();
    expect(noticeIsShown(NO_REACH)).toBe(false);
  });

  it("a setting says it may have been made where it never arrived, and stands as set where only the answer was lost", async () => {
    const shell = shellWith([writableRepository()]);
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const agents = await screen.findByRole("switch", { name: AGENTS_SWITCH });
    const press = async (): Promise<void> => {
      await waitFor(() => {
        expect(agents.getAttribute("aria-disabled")).toBeNull();
      });
      await user.click(agents);
    };

    loseBeforeArrival(shell, "settings", []);
    await press();
    await saysNotKnown();
    await dismissNotices();
    loseAnswersOnly(shell, "settings");
    await press();

    await waitFor(() => {
      expect(agents.getAttribute("aria-checked")).toBe("false");
    });
    expect(document.body.textContent).not.toContain(NO_REACH);
    expect(shell.callsTo("settings")).toHaveLength(2);
  });
});

/** acme/skills, whose new skills come off, and on would have agents change them. */
function shellWithNewOnesOff(): SkillStoreShell {
  return shellWith([
    {
      ...writableRepository(),
      follow: { newSkillsFolder: "skills", laterOn: false },
    },
  ]);
}

describe("two writes under one press, where the first answer is lost", () => {
  it("sends the second with the same press where the first is seen, and ends on what was picked, with no notice", async () => {
    const shell = shellWithNewOnesOff();
    loseTheFirst(shell, "settings", true);
    const { harness } = await openSources(shell, "admin");
    const user = userEvent.setup();

    await pick(user, newFrom("acme/skills"), PROPOSING);

    await waitFor(() => {
      expect(settingsSent(shell)).toHaveLength(2);
      expect(harness.queryClient.isMutating()).toBe(0);
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    expect(new Set(pressesSent(shell)).size).toBe(1);
    expect(picker(newFrom("acme/skills")).textContent).toBe(PROPOSING);
    // A notice of this case's own, drawn after any the change raised.
    act(() => {
      toast.info("after the change");
    });
    await findNotice("after the change");
    expect(noticeIsShown(NO_REACH)).toBe(false);
  });

  it("sends no second where the first is not to be seen, and says it may have been made", async () => {
    const shell = shellWithNewOnesOff();
    loseTheFirst(shell, "settings", false);
    const { harness } = await openSources(shell, "admin");
    const user = userEvent.setup();

    await pick(user, newFrom("acme/skills"), PROPOSING);

    await saysNotKnown();
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    expect(settingsSent(shell)).toHaveLength(1);
  });
});

/**
 * The store refuses `alpha` and answers nothing for `beta`, which it makes only
 * where `made`, as it does a turn by itself.
 */
function refuseAlphaLoseBeta(shell: SkillStoreShell, made: boolean): void {
  const store = shell.onWrite;
  shell.onWrite = (operation) => {
    if (operation.skillId !== "beta")
      return { status: 403, body: { code: "skill_reviewer_only" } };
    shell.losing.add("write");
    return made
      ? store(operation)
      : answered({ outcome: "turned", skillId: "beta", on: false });
  };
}

/**
 * The store's own answers, but beta's write is lost and not made, and alpha's
 * is refused where `refused`.
 */
function loseBetaAmongOthers(shell: SkillStoreShell, refused: boolean): void {
  const store = shell.onWrite;
  shell.onWrite = (operation) => {
    const lost = operation.skillId === "beta";
    if (lost) shell.losing.add("write");
    else shell.losing.delete("write");
    if (refused && operation.skillId === "alpha")
      return { status: 403, body: { code: "skill_reviewer_only" } };
    return lost
      ? answered({ outcome: "turned", skillId: "beta", on: false })
      : store(operation);
  };
}

function shellOfTwo(): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = ["alpha", "beta"].map((skillId) =>
    turnable(listedSkill({ skillId }), true),
  );
  return shell;
}

/** Ticks `names` in Shared, and turns them off. */
async function turnOff(
  shell: SkillStoreShell,
  names: readonly string[],
): Promise<void> {
  mountSkillsPage(shell, "team", "admin");
  const user = userEvent.setup();
  for (const name of names)
    await user.click(
      await screen.findByRole("checkbox", { name: `Select ${name}` }),
    );
  await user.click(
    within(selectionBar()).getByRole("button", { name: "Turn off" }),
  );
}

/** Says that nobody knows what became of them all, in `detail`'s words, and nothing of a refusal. */
async function saysOfSeveral(detail: string): Promise<void> {
  const notice = await findNotice(NO_REACH);
  expect(within(notice).getByText(detail)).toBeTruthy();
  expect(document.body.textContent).not.toContain(
    "Only an admin or editor can do this.",
  );
  expect(document.body.textContent).not.toMatch(/Couldn't (turn|approve)/);
}

describe("several at once, where one answer is lost", () => {
  it.each([
    {
      what: "that one is seen",
      made: true,
      said: "Turned off 2 skills.",
    },
    {
      what: "that one is not",
      made: false,
      said: "Turned off 1 skill. 1 may have been turned off.",
    },
  ])("counts the others, where $what", async ({ made, said }) => {
    const shell = shellOfTwo();
    // The stand-in's own turn, losing beta's answer.
    const store = shell.onWrite;
    shell.onWrite = (operation) => {
      const lost = operation.skillId === "beta";
      if (lost) shell.losing.add("write");
      else shell.losing.delete("write");
      return lost && !made
        ? answered({ outcome: "turned", skillId: "beta", on: false })
        : store(operation);
    };

    await turnOff(shell, ["alpha", "beta"]);

    expect(await findNotice(said)).toBeTruthy();
    expect(shell.writes()).toHaveLength(2);
  });

  it("says that a refused one and a lost one among them changed, couldn't be saved or may have been turned off", async () => {
    const shell = new SkillStoreShell();
    shell.skills = ["alpha", "beta", "gamma"].map((skillId) =>
      turnable(listedSkill({ skillId }), true),
    );
    loseBetaAmongOthers(shell, true);

    await turnOff(shell, ["alpha", "beta", "gamma"]);

    expect(
      await findNotice(
        "Turned off 1 skill. 2 changed, couldn't be saved or may have been turned off.",
      ),
    ).toBeTruthy();
    expect(shell.writes()).toHaveLength(3);
  });

  it.each([
    {
      decide: "Approve",
      refused: false,
      said: "Approved 2 of 3. The rest may have been approved.",
    },
    {
      decide: "Decline",
      refused: false,
      said: "Declined 2 of 3. The rest may have been declined.",
    },
    {
      decide: "Decline",
      refused: true,
      said: "Declined 1 of 3. The rest changed, couldn't be saved or may have been declined.",
    },
  ] as const)(
    "counts what $decide did in Needs approval, where one answer is lost and a refusal is among them: $refused",
    async ({ decide, refused, said }) => {
      const shell = new SkillStoreShell();
      shell.skills = ["alpha", "beta", "gamma"].map((name, index) =>
        ordinaryChangeSkill(name, `${name}-w1`, name, minutesAgo(60 - index)),
      );
      loseBetaAmongOthers(shell, refused);
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const table = await openNeedsApproval();
      await user.click(
        within(table).getByRole("checkbox", {
          name: "Select all waiting changes",
        }),
      );

      await user.click(
        within(selectionBar()).getByRole("button", { name: decide }),
      );

      expect(await findNotice(said)).toBeTruthy();
      expect(shell.writes()).toHaveLength(3);
    },
  );

  it("says some may have been made, and not why another was refused, where none is known to be", async () => {
    const shell = shellOfTwo();
    refuseAlphaLoseBeta(shell, false);

    await turnOff(shell, ["alpha", "beta"]);

    await saysOfSeveral(SOME_MAY_BE_MADE);
  });

  it("says the same of approving several in Needs approval", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      ordinaryChangeSkill("alpha", "alpha-w1", "Alpha.", minutesAgo(60)),
      ordinaryChangeSkill("beta", "beta-w1", "Beta.", minutesAgo(30)),
    ];
    refuseAlphaLoseBeta(shell, false);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const table = await openNeedsApproval();
    await user.click(
      within(table).getByRole("checkbox", {
        name: "Select all waiting changes",
      }),
    );

    await user.click(
      within(selectionBar()).getByRole("button", { name: "Approve" }),
    );

    await saysOfSeveral(SOME_MAY_BE_MADE);
    expect(shell.writes()).toHaveLength(2);
  });

  it("says the change, not some of them, where only one skill is picked", async () => {
    const shell = shellOfTwo();
    loseBeforeArrival(shell, "write", []);

    await turnOff(shell, ["beta"]);

    await saysOfSeveral(MAY_BE_MADE);
  });
});

describe("several deletions from the bar, where an answer is lost", () => {
  it.each<{
    readonly whose: string;
    readonly role: "admin" | "editor";
    readonly modes: Readonly<Record<string, ListedSkill["mode"]>>;
    /** The skills whose answer is lost; the others are confirmed. */
    readonly lost: readonly string[];
    readonly confirm: "Delete" | "Ask to delete";
    readonly notice: string;
  }>([
    {
      whose: "a member's two that an admin is asked for",
      role: "editor",
      modes: { alpha: "supervised", beta: "supervised" },
      lost: ["beta"],
      confirm: "Ask to delete",
      notice:
        "Asked an admin or editor to delete 1 skill. The other request may have been sent.",
    },
    {
      whose: "a member's three that an admin is asked for, two of them lost",
      role: "editor",
      modes: { alpha: "supervised", beta: "supervised", gamma: "supervised" },
      lost: ["beta", "gamma"],
      confirm: "Ask to delete",
      notice:
        "Asked an admin or editor to delete 1 skill. The other 2 requests may have been sent.",
    },
    {
      whose: "a member's one that goes at once and one that is asked for",
      role: "editor",
      modes: { alpha: "self_evolving", beta: "supervised" },
      lost: ["beta"],
      confirm: "Delete",
      notice: "Deleted 1 skill. The other change may have been made.",
    },
    {
      whose: "an admin's two",
      role: "admin",
      modes: { alpha: "supervised", beta: "supervised" },
      lost: ["beta"],
      confirm: "Delete",
      notice: "Deleted 1 skill. 1 may have been deleted.",
    },
  ])(
    "says what the others may have become, of $whose",
    async ({ role, modes, lost, confirm, notice }) => {
      const reviewer = role === "admin";
      const names = Object.keys(modes);
      const shell = new SkillStoreShell();
      shell.reviewer = reviewer;
      shell.skills = names.map((skillId) =>
        listedSkill({ skillId, reviewer, mode: modes[skillId] }),
      );
      shell.onWrite = (operation) => {
        const skillId = String(operation.skillId);
        if (lost.includes(skillId)) shell.losing.add("write");
        else shell.losing.delete("write");
        return answered({
          outcome:
            reviewer || modes[skillId] === "self_evolving" ? "live" : "waiting",
          skillId,
          version: `${skillId}-gone`,
        });
      };
      mountSkillsPage(shell, "team", role);
      const user = userEvent.setup();
      for (const name of names)
        await user.click(
          await screen.findByRole("checkbox", { name: `Select ${name}` }),
        );
      await user.click(
        within(selectionBar()).getByRole("button", { name: "Delete" }),
      );

      await user.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: confirm,
        }),
      );

      expect(await findNotice(notice)).toBeTruthy();
      expect(shell.writes()).toHaveLength(names.length);
    },
  );
});
