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
import {
  FROM_FOLLOWED,
  UNREACHABLE,
  actionsOf,
  followedSkill,
  githubBlock,
  lineOf,
  openActions,
  openSources,
  pickAction,
  querySelect,
  shellWith,
} from "./skill-settings-test-support";
import {
  SkillStoreShell,
  answered,
  findListRow,
  findNotice,
  listedSkill,
  minutesAgo,
  noticeIsShown,
  openPageTab,
  tooltipOf,
  unmountSkillsPage,
  type RepositoryRow,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

/** When a row says it was checked, and what it says is wrong there. */
function statesOf(name: string): string[] {
  return within(lineOf(name))
    .queryAllByText(
      /^(?:Checked .+|No access|Couldn't check|Some skills skipped|Read only)$/,
    )
    .map((state) => state.textContent);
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

describe("the GitHub block", () => {
  it("says there is no repository yet and how to add one", async () => {
    await openSources(new SkillStoreShell(), "admin");

    expect(lineOf("No repository yet").textContent).toBe(
      "Use Add skill to follow one, or to import some of its skills.",
    );
    expect(querySelect(FROM_FOLLOWED)).toBeNull();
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

    await openSources(shell, "admin");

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

    await openSources(shell, "admin");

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
      await openSources(shellWith([row()]), "admin");

      expect(statesOf(name)).toEqual(states);
      for (const [state, words] of why) {
        expect(await tooltipOf(within(lineOf(name)).getByText(state))).toBe(
          words,
        );
      }
    },
  );

  it("offers Check now for a branch, also Stop following for a followed one, and nothing for a tag or a commit", async () => {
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
    await openSources(shell, "admin");
    const user = userEvent.setup();

    expect(await menuOf(user, "acme/skills")).toEqual([
      "Check now",
      "Stop following…",
    ]);
    expect(await menuOf(user, "acme/handbook")).toEqual([
      "Check now",
      "Stop following…",
    ]);
    expect(await menuOf(user, "acme/library")).toEqual(["Check now"]);
    expect(actionsOf("acme/tagged")).toBeNull();
  });

  it("gives a member no menu on any row", async () => {
    const shell = shellWith([writableRepository(), importedRepository()]);
    shell.reviewer = false;

    await openSources(shell, "editor");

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
    "says $says of an import with $beside, and of how many only while following would not bring the rest",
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

      await openSources(shell, "admin");

      // Both rows may carry one name, so the import's is told by its own word.
      const imported = within(githubBlock())
        .getAllByText(/^acme\/library/i, { selector: "div" })
        .map((name) => name.nextElementSibling?.textContent)
        .filter((line) => line?.includes("Imported"));
      expect(imported).toEqual([`main·Imported·${says}·Checked 12m ago`]);
    },
  );

  it.each([
    { name: "acme/skills", count: "2 skills", rows: ["held-1", "held-2"] },
    { name: "acme/library", count: "1 of 40 skills", rows: ["taken"] },
  ])(
    "shows the skills of $name alone in Shared from its count",
    async ({ name, count, rows }) => {
      const shell = shellWith([
        writableRepository(),
        { ...importedRepository(), skills: [{ skillId: "taken" }] },
      ]);
      shell.skills = [
        followedSkill("held-1", "auto_update"),
        followedSkill("held-2", "frozen"),
        listedSkill({
          skillId: "taken",
          source: { kind: "repo", label: "acme/library", home: "traycer" },
        }),
        listedSkill({ skillId: "notes" }),
      ];
      await openSources(shell, "admin");
      const user = userEvent.setup();

      await user.click(
        within(lineOf(name)).getByRole("button", { name: count }),
      );

      expect(
        screen
          .getByRole("tab", { name: /^Shared/ })
          .getAttribute("aria-selected"),
      ).toBe("true");
      for (const row of rows) expect(await findListRow(row)).toBeTruthy();
      expect(
        ["held-1", "held-2", "taken", "notes"].filter(
          (skill) => screen.queryByRole("button", { name: skill }) !== null,
        ),
      ).toEqual(rows);
    },
  );

  it("leads nowhere from the count of a repository none of whose skills are listed", async () => {
    await openSources(shellWith([writableRepository()]), "admin");

    expect(within(lineOf("acme/skills")).getByText("2 skills")).toBeTruthy();
    expect(within(lineOf("acme/skills")).queryByRole("button")).toBeNull();
  });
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
    await openSources(shell, "admin");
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
    await openPageTab("Shared");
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
      await openSources(shell, "admin");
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
    await openSources(shell, "admin");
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
      ["Stop following…", "true"],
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
