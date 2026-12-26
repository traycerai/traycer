import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  readOnlyRepository,
  skillsOfRepository,
  writableRepository,
} from "./skill-repository-world";
import {
  FROM_FOLLOWED,
  NEW_SKILL,
  NO_ANSWER,
  UNREACHABLE,
  actionsOf,
  changesAsked,
  followedSkill,
  lineOf,
  openSources,
  pickAction,
  queryChangeFolder,
  querySelect,
  select,
  shellWith,
} from "./skill-settings-test-support";
import {
  ENVIRONMENT_ID,
  answered,
  findNotice,
  modeValue,
  noticeIsShown,
  unmountSkillsPage,
  type RepositoryRow,
  type SkillStoreShell,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

/** The question asked before a repository is no longer followed. */
async function askToStop(user: UserEvent, name: string): Promise<HTMLElement> {
  await pickAction(user, name, "Stop following…");
  return screen.findByRole("dialog", { name: `Stop following ${name}?` });
}

function radio(dialog: HTMLElement, label: string): HTMLElement {
  return within(dialog).getByRole("radio", { name: new RegExp(`^${label}`) });
}

function modeFromNowOn(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("combobox", { name: "Mode from now on" });
}

function confirmStop(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("button", { name: "Stop following" });
}

describe("Stop following", () => {
  it("names the branch, on the button and in the question, where two branches of one repository are followed", async () => {
    const shell = shellWith([
      writableRepository(),
      { ...writableRepository(), sourceId: "repo-next", ref: "next" },
      readOnlyRepository(),
    ]);
    await openSources(shell, "admin");
    const user = userEvent.setup();
    expect(
      screen
        .getAllByRole("button", { name: /^More actions for/ })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual([
      "More actions for acme/skills · main",
      "More actions for acme/skills · next",
      "More actions for acme/handbook",
    ]);

    const dialog = await askToStop(user, "acme/skills · next");
    await user.click(confirmStop(dialog));

    await findNotice("Stopped following acme/skills · next.");
    expect(
      shell.callsTo("repository/stop").map(({ body }) => body.sourceId),
    ).toEqual(["repo-next"]);
  });

  it("asks nothing about skills before it stops following a repository with none", async () => {
    const shell = shellWith([
      { ...writableRepository(), skills: [], skillsHeld: 0 },
    ]);
    await openSources(shell, "admin");
    const user = userEvent.setup();

    const dialog = await askToStop(user, "acme/skills");

    expect(within(dialog).getByText("It has no skills here.")).toBeTruthy();
    expect(within(dialog).queryByRole("radio")).toBeNull();
    await user.click(confirmStop(dialog));
    await findNotice("Stopped following acme/skills.");
    expect(shell.callsTo("repository/stop").map(({ body }) => body)).toEqual([
      {
        caller: { as: "person", environmentId: ENVIRONMENT_ID },
        sourceId: "repo-writable",
      },
    ]);
  });

  it.each([
    {
      asked: "a repository new skills do not go to",
      row: writableRepository,
      takesNewSkills: false,
      name: "acme/skills",
      says: "2 skills here come from it.",
    },
    {
      asked: "the folder new skills go to, with one skill here",
      row: (): RepositoryRow => ({
        ...writableRepository(),
        subpath: "tools",
        skills: skillsOfRepository(1),
      }),
      takesNewSkills: true,
      name: "acme/skills/tools",
      says: "1 skill here comes from it. New skills from agents start as Supervised again.",
    },
  ])(
    "asks what becomes of the skills before it stops following $asked",
    async ({ row, takesNewSkills, name, says }) => {
      const shell = shellWith([row()]);
      shell.newSkillsIn = takesNewSkills ? { sourceId: "repo-writable" } : null;
      await openSources(shell, "admin");
      const user = userEvent.setup();

      const dialog = await askToStop(user, name);

      expect(within(dialog).getByText(says)).toBeTruthy();
      expect(
        radio(dialog, "Keep a copy in Traycer").getAttribute("aria-checked"),
      ).toBe("true");
      expect(
        radio(dialog, "Delete its skills").getAttribute("aria-checked"),
      ).toBe("false");
      expect(
        within(dialog).getByText(
          "The same agents get them. Updates from GitHub stop.",
        ),
      ).toBeTruthy();
      expect(
        within(dialog).getByText("You can restore them from History."),
      ).toBeTruthy();
      expect(modeValue(modeFromNowOn(dialog))).toBe("Supervised");
      expect(confirmStop(dialog).getAttribute("data-variant")).toBe("default");
      // Red while the choice deletes, and there is no mode to go on with.
      await user.click(radio(dialog, "Delete its skills"));
      expect(within(dialog).queryByRole("combobox")).toBeNull();
      expect(confirmStop(dialog).getAttribute("data-variant")).toBe(
        "destructive",
      );
      expect(dialog.textContent).not.toMatch(/environment/i);

      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(shell.callsTo("repository/stop")).toEqual([]);
    },
  );

  it.each([
    {
      choice: "keeps",
      picks: ["Delete its skills", "Keep a copy in Traycer"],
      sent: { sourceId: "repo-writable" },
    },
    {
      choice: "deletes",
      picks: ["Delete its skills"],
      sent: { sourceId: "repo-writable", skills: "remove" },
    },
  ])(
    "$choice the skills as chosen, then the row and what only it offered are gone",
    async ({ picks, sent }) => {
      const shell = shellWith([writableRepository()]);
      shell.newSkillsIn = { sourceId: "repo-writable" };
      shell.onRepositoryStop = () => {
        // As the store leaves it: new skills are made in Traycer and wait.
        shell.repositories = [];
        shell.newSkillsIn = null;
        shell.newSkillsMode = "supervised";
        return answered({ outcome: "stopped" });
      };
      await openSources(shell, "admin");
      const user = userEvent.setup();
      const dialog = await askToStop(user, "acme/skills");
      for (const pick of picks) await user.click(radio(dialog, pick));

      await user.click(confirmStop(dialog));

      await findNotice("Stopped following acme/skills.");
      expect(shell.callsTo("repository/stop").map(({ body }) => body)).toEqual([
        {
          caller: { as: "person", environmentId: ENVIRONMENT_ID },
          ...sent,
        },
      ]);
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(lineOf("No repository yet")).toBeTruthy();
        expect(modeValue(select(NEW_SKILL))).toBe("Supervised");
        // Its row is gone, so the keyboard goes to the open tab.
        expect(document.activeElement).toBe(
          screen.getByRole("tab", { name: "Sources" }),
        );
      });
      expect(querySelect(FROM_FOLLOWED)).toBeNull();
      expect(queryChangeFolder()).toBeNull();
      await user.click(select(NEW_SKILL));
      expect(
        within(await screen.findByRole("listbox")).queryByText(/^Pull request/),
      ).toBeNull();
    },
  );

  it.each([
    {
      way: "Cancel",
      close: (user: UserEvent, dialog: HTMLElement) =>
        user.click(within(dialog).getByRole("button", { name: "Cancel" })),
    },
    { way: "Escape", close: (user: UserEvent) => user.keyboard("{Escape}") },
  ])(
    "gives the keyboard back to that row's menu button when the question is closed with $way",
    async ({ close }) => {
      await openSources(
        shellWith([writableRepository(), readOnlyRepository()]),
        "admin",
      );
      const user = userEvent.setup();
      const dialog = await askToStop(user, "acme/handbook");

      await close(user, dialog);

      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(document.activeElement).toBe(actionsOf("acme/handbook"));
      });
    },
  );

  it("says it couldn't stop following, and why, and the repository stays", async () => {
    const shell = shellWith([writableRepository()]);
    shell.failing.set("repository/stop", { kind: "no_response" });
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const dialog = await askToStop(user, "acme/skills");

    await user.click(confirmStop(dialog));

    const notice = await findNotice("Couldn't stop following acme/skills.");
    expect(within(notice).getByText(UNREACHABLE)).toBeTruthy();
    expect(noticeIsShown("Stopped following acme/skills.")).toBe(false);
    expect(lineOf("acme/skills")).toBeTruthy();
  });
});

describe("the mode the kept skills go on with", () => {
  /** Follows a repository of two skills: `held-1` on Auto-update, `held-2` Frozen. */
  function shellKeeping(): SkillStoreShell {
    const shell = shellWith([writableRepository()]);
    shell.skills = [
      followedSkill("held-1", "auto_update"),
      followedSkill("held-2", "frozen"),
    ];
    return shell;
  }

  async function stopKeepingOn(
    shell: SkillStoreShell,
    mode: "Self-evolving" | "Supervised" | "Frozen",
  ): Promise<void> {
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const dialog = await askToStop(user, "acme/skills");
    await user.click(modeFromNowOn(dialog));
    await user.click(
      within(await screen.findByRole("listbox")).getByText(mode),
    );
    await user.click(confirmStop(dialog));
  }

  it.each([
    {
      mode: "Supervised" as const,
      sent: [{ skillId: "held-2", mode: "frozen", reason: "Set to Frozen" }],
    },
    {
      mode: "Self-evolving" as const,
      sent: [
        {
          skillId: "held-1",
          mode: "self_evolving",
          reason: "Set to Self-evolving",
        },
        { skillId: "held-2", mode: "frozen", reason: "Set to Frozen" },
      ],
    },
    {
      mode: "Frozen" as const,
      sent: [
        { skillId: "held-1", mode: "frozen", reason: "Set to Frozen" },
        { skillId: "held-2", mode: "frozen", reason: "Set to Frozen" },
      ],
    },
  ])(
    "is $mode once the repository is stopped, and a Frozen skill stays Frozen",
    async ({ mode, sent }) => {
      const shell = shellKeeping();

      await stopKeepingOn(shell, mode);

      await findNotice("Stopped following acme/skills.");
      expect(shell.writes()).toEqual(
        sent.map((write) => ({ kind: "set_mode", ...write })),
      );
      expect(changesAsked(shell)[0]).toBe("repository/stop");
    },
  );

  it.each([
    { frozen: 1, says: "The Frozen one stays Frozen." },
    { frozen: 2, says: "The 2 Frozen ones stay Frozen." },
  ])(
    "says which stay Frozen, with $frozen of them, until Frozen is picked for all",
    async ({ frozen, says }) => {
      const shell = shellKeeping();
      shell.skills = [
        followedSkill("held-1", frozen === 2 ? "frozen" : "auto_update"),
        followedSkill("held-2", "frozen"),
      ];
      await openSources(shell, "admin");
      const user = userEvent.setup();
      const dialog = await askToStop(user, "acme/skills");
      expect(within(dialog).getByText(says)).toBeTruthy();

      await user.click(modeFromNowOn(dialog));
      await user.click(
        within(await screen.findByRole("listbox")).getByText("Frozen"),
      );

      expect(within(dialog).queryByText(says)).toBeNull();
    },
  );

  it("sets no mode when the skills are deleted, also after one was picked", async () => {
    const shell = shellKeeping();
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const dialog = await askToStop(user, "acme/skills");
    await user.click(radio(dialog, "Delete its skills"));

    await user.click(confirmStop(dialog));

    await findNotice("Stopped following acme/skills.");
    expect(changesAsked(shell)).toEqual(["repository/stop"]);
  });

  it("sets no mode when it couldn't stop following", async () => {
    const shell = shellKeeping();
    shell.failing.set("repository/stop", NO_ANSWER);

    await stopKeepingOn(shell, "Self-evolving");

    await findNotice("Couldn't stop following acme/skills.");
    expect(shell.writes()).toEqual([]);
  });

  it.each([
    {
      failed: ["held-2"],
      notice: "Couldn't set the mode of held-2.",
      why: "acme/skills is no longer followed. The skill is on Supervised.",
    },
    {
      failed: ["held-1", "held-2"],
      notice: "Couldn't set the mode of held-1 and held-2.",
      why: "acme/skills is no longer followed. These skills are on Supervised.",
    },
  ])(
    "says in one notice that it is no longer followed and that $failed did not get theirs",
    async ({ failed, notice, why }) => {
      const shell = shellKeeping();
      const answer = shell.onWrite;
      shell.onWrite = (operation) =>
        failed.includes(String(operation.skillId))
          ? { status: 500, body: { code: "internal_error" } }
          : answer(operation);

      await stopKeepingOn(shell, "Self-evolving");

      expect(within(await findNotice(notice)).getByText(why)).toBeTruthy();
      expect(noticeIsShown("Stopped following acme/skills.")).toBe(false);
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
    },
  );
});
