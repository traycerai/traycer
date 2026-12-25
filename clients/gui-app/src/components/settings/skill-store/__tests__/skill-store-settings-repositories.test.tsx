import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  BRANCH_GONE,
  GITHUB_LIMITS,
  importedRepository,
  readOnlyRepository,
  skillsOfRepository,
  unreadableRepository,
  writableRepository,
} from "./skill-repository-world";
import { openSettings } from "./skill-settings-test-support";
import {
  ENVIRONMENT_ID,
  SkillStoreShell,
  answered,
  findListRow,
  findNotice,
  listedSkill,
  minutesAgo,
  modeValue,
  noticeIsShown,
  openPageTab,
  optionsOf,
  tooltipOf,
  unmountSkillsPage,
  type RepositoryRow,
} from "./skill-store-test-support";
import { addSkillDialog } from "@/components/settings/settings-lazy";

await addSkillDialog.preload();

afterEach(unmountSkillsPage);

const UNREACHABLE = "Couldn't reach Traycer. Try again in a moment.";

function shellWith(repositories: RepositoryRow[]): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.repositories = repositories;
  return shell;
}

/** What a repository's row says under its name. */
function lineOf(name: string): HTMLElement {
  const block = screen.getByTestId("skills-settings-repositories");
  const line = within(block).getByText(name, {
    selector: "div",
  }).nextElementSibling;
  if (!(line instanceof HTMLElement)) throw new Error(`No row for ${name}.`);
  return line;
}

/** When a row says it was checked, and what it says is wrong there. */
function statesOf(name: string): string[] {
  return within(lineOf(name))
    .queryAllByText(
      /^(?:Checked .+|No access|Couldn't check|Some skills skipped|Read only)$/,
    )
    .map((state) => state.textContent);
}

function actionsOf(name: string): HTMLElement | null {
  return screen.queryByRole("button", { name: `More actions for ${name}` });
}

async function openActions(
  user: UserEvent,
  name: string,
): Promise<HTMLElement> {
  await user.click(
    screen.getByRole("button", { name: `More actions for ${name}` }),
  );
  return screen.findByRole("menu");
}

/** A row's menu, top to bottom, closed again. */
async function menuOf(user: UserEvent, name: string): Promise<string[]> {
  const menu = await openActions(user, name);
  const items = within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
  await user.keyboard("{Escape}");
  await waitFor(() => {
    expect(screen.queryByRole("menu")).toBeNull();
  });
  return items;
}

async function pickAction(
  user: UserEvent,
  name: string,
  action: "Check now" | "Stop following",
): Promise<void> {
  const menu = await openActions(user, name);
  await user.click(within(menu).getByRole("menuitem", { name: action }));
}

/** The question asked before a repository is no longer followed. */
async function askToStop(user: UserEvent, name: string): Promise<HTMLElement> {
  await pickAction(user, name, "Stop following");
  return screen.findByRole("dialog", { name: `Stop following ${name}?` });
}

function radio(dialog: HTMLElement, label: string): HTMLElement {
  return within(dialog).getByRole("radio", { name: new RegExp(`^${label}`) });
}

function confirmStop(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("button", { name: "Stop following" });
}

describe("the Repositories block", () => {
  it("is not there while no skill comes from a repository", async () => {
    await openSettings(new SkillStoreShell(), "admin");

    expect(screen.queryByRole("heading", { name: "Repositories" })).toBeNull();
  });

  it("says of each repository its ref, whether it is followed or imported, its skills and when it was checked", async () => {
    const shell = shellWith([
      // A followed repository says what is here, however many it held.
      { ...writableRepository(), skillsHeld: 40 },
      {
        ...writableRepository(),
        sourceId: "repo-tools",
        subpath: "tools",
        skills: skillsOfRepository(1),
      },
      // Pushed to since the last check, which is owed.
      {
        ...writableRepository(),
        sourceId: "repo-pushed",
        repo: "pushed",
        lastCheckedAt: null,
      },
      importedRepository(),
      {
        ...importedRepository(),
        sourceId: "repo-whole",
        repo: "whole",
        skillsHeld: 12,
      },
      {
        ...importedRepository(),
        sourceId: "repo-uncounted",
        repo: "uncounted",
        skillsHeld: null,
      },
      {
        ...importedRepository(),
        sourceId: "repo-tagged",
        repo: "tagged",
        refKind: "pinned",
        ref: "v1.2.0",
        lastCheckedAt: null,
      },
      {
        ...importedRepository(),
        sourceId: "repo-commit",
        repo: "commit",
        refKind: "pinned",
        ref: "0123456789abcdef0123456789abcdef01234567",
        lastCheckedAt: null,
      },
    ]);

    await openSettings(shell, "admin");

    for (const [name, line] of [
      ["acme/skills", "main·Followed·2 skills·Checked 12m ago"],
      ["acme/skills/tools", "main·Followed·1 skill·Checked 12m ago"],
      ["acme/pushed", "main·Followed·2 skills"],
      ["acme/library", "main·Imported·12 of 40 skills·Checked 12m ago"],
      ["acme/whole", "main·Imported·12 skills·Checked 12m ago"],
      ["acme/uncounted", "main·Imported·12 skills·Checked 12m ago"],
      ["acme/tagged", "v1.2.0·Imported·12 of 40 skills"],
      ["acme/commit", "0123456·Imported·12 of 40 skills"],
    ]) {
      expect(lineOf(name).textContent).toBe(line);
    }
    expect(document.body.textContent).not.toMatch(/environment/i);
  });

  it("says No skills yet of a repository that holds none, and 0 skills of one whose skills did not come", async () => {
    const empty = { ...writableRepository(), skills: [] };
    const shell = shellWith([
      { ...empty, skillsHeld: 0 },
      { ...empty, sourceId: "repo-taken", repo: "taken", skillsHeld: 2 },
    ]);

    await openSettings(shell, "admin");

    expect(lineOf("acme/skills").textContent).toBe(
      "main·Followed·No skills yet·Checked 12m ago",
    );
    expect(lineOf("acme/taken").textContent).toBe(
      "main·Followed·0 skills·Checked 12m ago",
    );
  });

  it.each([
    {
      repository: "a followed one Traycer may write to",
      name: "acme/skills",
      row: writableRepository,
      states: ["Checked 12m ago"],
      why: [],
    },
    {
      repository: "a followed one Traycer may only read",
      name: "acme/handbook",
      row: readOnlyRepository,
      states: ["Checked 12m ago", "Read only"],
      why: [["Read only", "Traycer can't open pull requests here."]],
    },
    {
      repository: "an imported one Traycer may only read",
      name: "acme/library",
      row: importedRepository,
      states: ["Checked 12m ago"],
      why: [],
    },
    {
      repository: "one Traycer cannot see",
      name: "acme/private",
      row: unreadableRepository,
      states: ["No access"],
      why: [
        [
          "No access",
          "Traycer can't see this repository. If it is private, connect it.",
        ],
      ],
    },
    {
      repository: "one GitHub is limiting",
      name: "acme/skills",
      row: (): RepositoryRow => ({
        ...writableRepository(),
        failure: { kind: "rate_limited", message: GITHUB_LIMITS },
      }),
      states: ["Couldn't check"],
      why: [["Couldn't check", GITHUB_LIMITS]],
    },
    {
      repository: "one whose branch is gone",
      name: "acme/skills",
      row: (): RepositoryRow => ({
        ...writableRepository(),
        failure: BRANCH_GONE,
      }),
      states: ["Couldn't check"],
      why: [["Couldn't check", BRANCH_GONE.message]],
    },
    {
      repository: "one whose check failed",
      name: "acme/skills",
      row: (): RepositoryRow => ({
        ...writableRepository(),
        failure: {
          kind: "failed",
          message: "Could not read acme/skills: the repository is empty.",
        },
      }),
      states: ["Couldn't check"],
      why: [
        [
          "Couldn't check",
          "Could not read acme/skills: the repository is empty.",
        ],
      ],
    },
    {
      repository: "one with a skill that could not be read",
      name: "acme/skills",
      row: (): RepositoryRow => ({
        ...writableRepository(),
        failure: {
          kind: "skill_unreadable",
          message:
            "Could not read acme/skills: SKILL.md has no name or description.",
        },
      }),
      states: ["Checked 12m ago", "Some skills skipped"],
      why: [
        [
          "Some skills skipped",
          "Could not read acme/skills: SKILL.md has no name or description.",
        ],
      ],
    },
    {
      repository: "one with more skills than may be followed",
      name: "acme/skills",
      row: (): RepositoryRow => ({
        ...writableRepository(),
        failure: {
          kind: "too_many_skills",
          message:
            "acme/skills has more than 500 skills. Follow a smaller folder.",
        },
      }),
      states: ["Checked 12m ago", "Some skills skipped"],
      why: [
        [
          "Some skills skipped",
          "acme/skills has more than 500 skills. Follow a smaller folder.",
        ],
      ],
    },
  ])(
    "says of $repository when it was checked and what is wrong, with why on hover",
    async ({ name, row, states, why }) => {
      await openSettings(shellWith([row()]), "admin");

      expect(statesOf(name)).toEqual(states);
      for (const [state, words] of why) {
        expect(await tooltipOf(within(lineOf(name)).getByText(state))).toBe(
          words,
        );
      }
    },
  );

  it("offers Check now for a branch and Stop following for a followed one, and nothing for a tag or a commit", async () => {
    const shell = shellWith([
      writableRepository(),
      readOnlyRepository(),
      importedRepository(),
      {
        ...importedRepository(),
        sourceId: "repo-tagged",
        repo: "tagged",
        refKind: "pinned",
        ref: "v1.2.0",
      },
    ]);
    await openSettings(shell, "admin");
    const user = userEvent.setup();

    expect(await menuOf(user, "acme/skills")).toEqual([
      "Check now",
      "Stop following",
    ]);
    expect(await menuOf(user, "acme/handbook")).toEqual([
      "Check now",
      "Stop following",
    ]);
    expect(await menuOf(user, "acme/library")).toEqual(["Check now"]);
    expect(actionsOf("acme/tagged")).toBeNull();
  });

  it("gives a member no menu on any row", async () => {
    const shell = shellWith([writableRepository(), importedRepository()]);
    shell.reviewer = false;

    await openSettings(shell, "editor");

    expect(lineOf("acme/skills")).toBeTruthy();
    expect(lineOf("acme/library")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /^More actions for/ }),
    ).toBeNull();
  });

  it.each([
    { beside: "it followed", followed: {}, says: "12 skills" },
    {
      beside: "it followed, spelled another way",
      followed: { owner: "Acme", repo: "Library" },
      says: "12 skills",
    },
    {
      beside: "another folder of it followed",
      followed: { subpath: "tools" },
      says: "12 of 40 skills",
    },
    {
      beside: "another branch of it followed",
      followed: { ref: "next" },
      says: "12 of 40 skills",
    },
  ])(
    "says $says of an import with $beside, and leads to the rest only while following would not bring them",
    async ({ followed, says }) => {
      const shell = shellWith([
        importedRepository(),
        {
          ...writableRepository(),
          sourceId: "repo-followed",
          repo: "library",
          ...followed,
        },
      ]);

      await openSettings(shell, "admin");

      // Both rows may carry one name, so the import's is told by its own word.
      const imported = within(
        screen.getByTestId("skills-settings-repositories"),
      )
        .getAllByText(/^acme\/library/i, { selector: "div" })
        .map((name) => name.nextElementSibling?.textContent)
        .filter((line) => line?.includes("Imported"));
      expect(imported).toEqual([`main·Imported·${says}·Checked 12m ago`]);
      expect(
        screen.queryByRole("button", { name: "12 of 40 skills" }) !== null,
      ).toBe(says === "12 of 40 skills");
    },
  );

  it.each([
    {
      of: "a repository",
      subpath: "",
      link: "https://github.com/acme/library/tree/main",
    },
    {
      of: "a folder of one",
      subpath: "docs/skills",
      link: "https://github.com/acme/library/tree/main/docs/skills",
    },
  ])(
    "opens Add skill on $of from its count, to take more of it",
    async ({ subpath, link }) => {
      const shell = shellWith([{ ...importedRepository(), subpath }]);
      await openSettings(shell, "admin");
      const user = userEvent.setup();

      await user.click(screen.getByRole("button", { name: "12 of 40 skills" }));

      expect(
        await screen.findByRole("dialog", { name: "Add skill" }),
      ).toBeTruthy();
      await waitFor(() => {
        expect(
          shell.callsTo("repository/scan").map(({ body }) => body.input),
        ).toEqual([link]);
      });
    },
  );
});

describe("Check now", () => {
  it("checks that repository at once, and the row and the list show what came", async () => {
    const shell = shellWith([
      { ...writableRepository(), lastCheckedAt: minutesAgo(40.5) },
    ]);
    shell.skills = [listedSkill({ skillId: "notes" })];
    shell.onRepositoryCheck = () => {
      shell.repositories = [
        {
          ...writableRepository(),
          skills: skillsOfRepository(3),
          lastCheckedAt: Date.now(),
        },
      ];
      shell.skills = [...shell.skills, listedSkill({ skillId: "came" })];
      return answered({ failures: [] });
    };
    await openSettings(shell, "admin");
    const user = userEvent.setup();
    expect(statesOf("acme/skills")).toEqual(["Checked 40m ago"]);

    await pickAction(user, "acme/skills", "Check now");

    await findNotice("Checked acme/skills.");
    await waitFor(() => {
      expect(lineOf("acme/skills").textContent).toMatch(
        /^main·Followed·3 skills·Checked just now$/i,
      );
    });
    expect(
      shell.callsTo("repository/check").map(({ body }) => body.sourceId),
    ).toEqual(["repo-writable"]);
    await openPageTab("Skills");
    expect(await findListRow("came")).toBeTruthy();
  });

  it.each([
    {
      failure: "GitHub is limiting requests",
      arrange: (shell: SkillStoreShell) => {
        shell.onRepositoryCheck = () => {
          const failure = { kind: "rate_limited", message: GITHUB_LIMITS };
          shell.repositories = [{ ...writableRepository(), failure }];
          return answered({ failures: [failure] });
        };
      },
      cause: GITHUB_LIMITS,
      states: ["Couldn't check"],
    },
    {
      failure: "Traycer does not answer",
      arrange: (shell: SkillStoreShell) => {
        shell.failing.set("repository/check", { kind: "no_response" });
      },
      cause: UNREACHABLE,
      states: ["Checked 12m ago"],
    },
  ])(
    "says it couldn't check, and not that it checked, when $failure",
    async ({ arrange, cause, states }) => {
      const shell = shellWith([writableRepository()]);
      arrange(shell);
      await openSettings(shell, "admin");
      const user = userEvent.setup();

      await pickAction(user, "acme/skills", "Check now");

      const notice = await findNotice("Couldn't check acme/skills.");
      expect(within(notice).getByText(cause)).toBeTruthy();
      await waitFor(() => {
        expect(statesOf("acme/skills")).toEqual(states);
      });
      expect(noticeIsShown("Checked acme/skills.")).toBe(false);
    },
  );
});

describe("the row's menu button", () => {
  it("keeps the keyboard while Check now runs, with the menu's two entries off", async () => {
    const shell = shellWith([writableRepository()]);
    shell.onRepositoryCheck = () => {
      shell.repositories = [
        { ...writableRepository(), lastCheckedAt: Date.now() },
      ];
      return answered({ failures: [] });
    };
    const release = shell.hold("repository/check");
    await openSettings(shell, "admin");
    const user = userEvent.setup();
    const more = screen.getByRole("button", {
      name: "More actions for acme/skills",
    });

    await pickAction(user, "acme/skills", "Check now");

    await waitFor(() => {
      expect(shell.callsTo("repository/check")).toHaveLength(1);
      expect(document.activeElement).toBe(more);
    });
    expect(more.hasAttribute("disabled")).toBe(false);
    const off = within(await openActions(user, "acme/skills"))
      .getAllByRole("menuitem")
      .map((item) => [item.textContent, item.getAttribute("aria-disabled")]);
    expect(off).toEqual([
      ["Check now", "true"],
      ["Stop following", "true"],
    ]);
    await user.keyboard("{Escape}");

    release();
    // The row has been read again once it says so.
    await waitFor(() => {
      expect(statesOf("acme/skills")).toEqual([
        expect.stringMatching(/^Checked just now$/i),
      ]);
    });
    expect(document.activeElement).toBe(more);
  });
});

describe("Stop following", () => {
  it("names the branch, on the button and in the question, where two branches of one repository are followed", async () => {
    const shell = shellWith([
      writableRepository(),
      { ...writableRepository(), sourceId: "repo-next", ref: "next" },
      readOnlyRepository(),
    ]);
    await openSettings(shell, "admin");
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
    await openSettings(shell, "admin");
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
      says: "1 skill here comes from it. New skills are made in Traycer again and wait for approval.",
    },
  ])(
    "asks what becomes of the skills before it stops following $asked",
    async ({ row, takesNewSkills, name, says }) => {
      const shell = shellWith([row()]);
      shell.newSkillsIn = takesNewSkills ? { sourceId: "repo-writable" } : null;
      await openSettings(shell, "admin");
      const user = userEvent.setup();

      const dialog = await askToStop(user, name);

      expect(within(dialog).getByText(says)).toBeTruthy();
      expect(
        radio(dialog, "Keep its skills").getAttribute("aria-checked"),
      ).toBe("true");
      expect(
        radio(dialog, "Remove its skills").getAttribute("aria-checked"),
      ).toBe("false");
      expect(
        within(dialog).getByText(
          `They stay as skills made here, on Supervised. No more updates from ${name}.`,
        ),
      ).toBeTruthy();
      expect(
        within(dialog).getByText(
          "They go to Deleted. You can restore them there.",
        ),
      ).toBeTruthy();
      expect(confirmStop(dialog).getAttribute("data-variant")).toBe("default");
      // Red while the choice removes.
      await user.click(radio(dialog, "Remove its skills"));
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
      picks: ["Remove its skills", "Keep its skills"],
      sent: { sourceId: "repo-writable" },
    },
    {
      choice: "removes",
      picks: ["Remove its skills"],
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
      await openSettings(shell, "admin");
      const user = userEvent.setup();
      const madeHere = () =>
        screen.getByRole("combobox", { name: "Made here" });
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
        expect(
          screen.queryByRole("heading", { name: "Repositories" }),
        ).toBeNull();
        expect(modeValue(madeHere())).toBe("Wait for approval");
        // Its row is gone, so the keyboard goes to the open tab.
        expect(document.activeElement).toBe(
          screen.getByRole("tab", { name: "Settings" }),
        );
      });
      expect(
        screen.queryByRole("combobox", { name: "From a followed repository" }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Change the folder" }),
      ).toBeNull();
      expect(await optionsOf(user, madeHere())).toEqual([
        "Used at once",
        "Wait for approval",
      ]);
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
      await openSettings(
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
    await openSettings(shell, "admin");
    const user = userEvent.setup();
    const dialog = await askToStop(user, "acme/skills");

    await user.click(confirmStop(dialog));

    const notice = await findNotice("Couldn't stop following acme/skills.");
    expect(within(notice).getByText(UNREACHABLE)).toBeTruthy();
    expect(noticeIsShown("Stopped following acme/skills.")).toBe(false);
    expect(lineOf("acme/skills")).toBeTruthy();
  });
});
