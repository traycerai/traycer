import "../../../../../__tests__/test-browser-apis";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BRANCH_GONE,
  GITHUB_LIMITS,
  importedRepository,
  readOnlyRepository,
  unreadableRepository,
  writableRepository,
} from "./skill-repository-world";
import {
  NEW_FROM_AGENTS,
  NO_NEW_ARRIVE,
  TRAYCER_SOURCE,
  UNREACHABLE,
  followedSkill,
  isSpinning,
  moreFor,
  newFrom,
  openMore,
  openSources,
  pickMore,
  picker,
  shellWith,
  sourceNames,
  sourceRow,
  sourcesTable,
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
  traycerSkill,
  unmountSkillsPage,
  type ListedSkill,
  type RepositoryRow,
} from "./skill-store-test-support";

afterEach(() => {
  vi.useRealTimers();
  unmountSkillsPage();
});

const HANDLE = "acme/skills";

/** `skill`, turned off. */
function off(skill: ListedSkill): ListedSkill {
  if (skill.inUse === null) throw new Error("Not in use.");
  return { ...skill, inUse: { ...skill.inUse, on: false } };
}

/** The status of a repository's row: what a check found, for as long as it stands. */
function said(name: string): string {
  return within(sourceRow(name)).getByRole("status").textContent;
}

/** The names of the skills Shared shows. */
async function shownInShared(all: readonly string[]): Promise<string[]> {
  await screen.findByRole("table", { name: "Skills" });
  return all.filter((name) => screen.queryByRole("button", { name }) !== null);
}

describe("SO4: how many skills came from each source", () => {
  function shell(): SkillStoreShell {
    const held = shellWith([
      {
        ...writableRepository(),
        skills: [{ skillId: "held-1" }, { skillId: "held-2" }],
      },
      {
        ...importedRepository(),
        skills: [{ skillId: "taken" }],
        skillsHeld: 40,
      },
    ]);
    held.skills = [
      followedSkill("held-1", "auto_update", HANDLE, ""),
      off(followedSkill("held-2", "frozen", HANDLE, "")),
      listedSkill({
        skillId: "taken",
        source: { kind: "repo", label: "acme/library", home: "traycer" },
      }),
      listedSkill({ skillId: "notes" }),
    ];
    held.traycerSkills = [
      traycerSkill({ name: "plan" }),
      traycerSkill({
        name: "debug",
        off: { by: "Dana", at: minutesAgo(5) },
      }),
    ];
    return held;
  }

  const ALL = ["held-1", "held-2", "taken", "notes", "plan", "debug"];

  it("counts them in every row, with how many are off only where some are", async () => {
    await openSources(shell(), "admin");
    const counted = (name: string) => {
      const [about] = within(sourceRow(name)).getAllByRole("cell");
      return [
        within(about).getByRole("button").textContent,
        within(about).queryByText(/^\d+ off$/)?.textContent ?? null,
      ];
    };

    expect(counted("Made here")).toEqual(["1 skill", null]);
    expect(counted(HANDLE)).toEqual(["2 skills", "1 off"]);
    expect(counted("acme/library")).toEqual(["1 of 40 skills imported", null]);
    expect(counted(TRAYCER_SOURCE)).toEqual(["2 skills", "1 off"]);
  });

  it.each([
    { source: "Made here", count: "1 skill", shown: ["notes"] },
    { source: HANDLE, count: "2 skills", shown: ["held-1", "held-2"] },
    { source: "acme/library", count: "1 of 40", shown: ["taken"] },
    { source: TRAYCER_SOURCE, count: "2 skills", shown: ["plan", "debug"] },
  ])(
    "shows exactly those in Shared from the count of $source",
    async ({ source, count, shown }) => {
      await openSources(shell(), "admin");
      const user = userEvent.setup();

      await user.click(
        within(sourceRow(source)).getByRole("button", {
          name: new RegExp(`^${count}`),
        }),
      );

      expect(
        screen
          .getByRole("tab", { name: /^Shared/ })
          .getAttribute("aria-selected"),
      ).toBe("true");
      await findListRow(shown[0]);
      expect(await shownInShared(ALL)).toEqual(shown);
    },
  );

  it("shows only its own from the count of one of two followed folders of one repository", async () => {
    const shell = shellWith([
      {
        ...writableRepository(),
        sourceId: "repo-tools",
        subpath: "tools",
        skills: [{ skillId: "hammer" }],
      },
      {
        ...writableRepository(),
        sourceId: "repo-docs",
        subpath: "docs",
        skills: [{ skillId: "guide" }],
      },
    ]);
    shell.skills = [
      followedSkill("hammer", "auto_update", HANDLE, "tools"),
      followedSkill("guide", "auto_update", HANDLE, "docs"),
    ];
    await openSources(shell, "admin");
    const user = userEvent.setup();

    await user.click(
      within(sourceRow("acme/skills/tools")).getByRole("button", {
        name: "1 skill",
      }),
    );

    await findListRow("hammer");
    expect(await shownInShared(["hammer", "guide"])).toEqual(["hammer"]);
  });
});

describe("SO10 and SO11: what each source says", () => {
  it("has a row for Made here and Traycer alone where no repository is followed, with no way to add one there", async () => {
    await openSources(new SkillStoreShell(), "admin");

    expect(sourceNames()).toEqual(["Made here", TRAYCER_SOURCE]);
    expect(
      within(sourcesTable()).queryByRole("button", { name: /repository/i }),
    ).toBeNull();
  });

  it("says of an imported repository that new skills don't arrive, with nothing to press in the sentence", async () => {
    await openSources(shellWith([importedRepository()]), "admin");

    const sentence = within(sourceRow("acme/library")).getByText(NO_NEW_ARRIVE);

    expect(within(sentence).queryAllByRole("button")).toEqual([]);
    expect(within(sentence).queryByRole("combobox")).toBeNull();
    expect(
      screen.queryByRole("combobox", { name: newFrom("acme/library") }),
    ).toBeNull();
  });

  it("offers Stop following on a followed one, Check now on any branch, and no menu on a tag or a commit", async () => {
    await openSources(
      shellWith([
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
      ]),
      "admin",
    );
    const user = userEvent.setup();
    const items = async (name: string) => {
      const menu = await openMore(user, name);
      const found = within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.firstChild?.textContent ?? item.textContent);
      await user.keyboard("{Escape}");
      await waitFor(() => {
        expect(screen.queryByRole("menu")).toBeNull();
      });
      // Escape closes the menu alone, and the keyboard is on what opened it.
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: moreFor(name) }),
      );
      return found;
    };

    expect(await items(HANDLE)).toEqual([
      expect.stringMatching(/^Check now/),
      "Stop following…",
    ]);
    expect(await items("acme/handbook")).toEqual([
      expect.stringMatching(/^Check now/),
      "Stop following…",
    ]);
    expect(await items("acme/library")).toEqual([
      expect.stringMatching(/^Check now/),
    ]);
    expect(
      screen.queryByRole("button", { name: moreFor("acme/tagged") }),
    ).toBeNull();
  });

  it.each([
    {
      wrong: "Traycer can't see it",
      name: "acme/private",
      row: unreadableRepository(),
      mark: "No access",
      why: "Traycer can't see this repository. If it is private, connect it.",
    },
    {
      wrong: "GitHub is limiting requests",
      name: HANDLE,
      row: {
        ...writableRepository(),
        failure: { kind: "rate_limited", message: GITHUB_LIMITS },
      },
      mark: "Couldn't check",
      why: GITHUB_LIMITS,
    },
    {
      wrong: "its branch is gone",
      name: HANDLE,
      row: { ...writableRepository(), failure: BRANCH_GONE },
      mark: "Couldn't check",
      why: BRANCH_GONE.message,
    },
    {
      wrong: "a skill in it can't be read",
      name: HANDLE,
      row: {
        ...writableRepository(),
        failure: { kind: "skill_unreadable", message: "SKILL.md has no name." },
      },
      mark: "Some skills skipped",
      why: "SKILL.md has no name.",
    },
  ])(
    "marks a row where $wrong, with why on hover",
    async ({ name, row, mark, why }) => {
      await openSources(shellWith([row satisfies RepositoryRow]), "admin");

      const badge = within(sourceRow(name)).getByText(mark);

      expect(await tooltipOf(badge)).toBe(why);
    },
  );

  it("says why some skills were skipped on a press alone, as a finger has no hover", async () => {
    const why = "SKILL.md has no name.";
    await openSources(
      shellWith([
        {
          ...writableRepository(),
          failure: { kind: "skill_unreadable", message: why },
        },
      ]),
      "admin",
    );
    const mark = within(sourceRow(HANDLE)).getByRole("button", {
      name: "Some skills skipped",
    });
    expect(screen.queryByRole("tooltip")).toBeNull();

    // The press and nothing before it: no pointer over it, no focus on it.
    fireEvent.click(mark);

    expect((await screen.findByRole("tooltip")).textContent).toBe(why);
  });
});

describe("SO5: Check now", () => {
  it("says when it was last checked, says it is checking, and checks that repository alone", async () => {
    const shell = shellWith([
      { ...writableRepository(), lastCheckedAt: minutesAgo(40.5) },
      readOnlyRepository(),
    ]);
    const release = shell.hold("repository/check");
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const menu = await openMore(user, HANDLE);
    expect(
      within(menu).getByRole("menuitem", { name: /^Check now/ }).textContent,
    ).toContain("40m ago");
    await user.click(
      within(menu).getByRole("menuitem", { name: /^Check now/ }),
    );

    await waitFor(() => {
      expect(said(HANDLE)).toBe("Checking…");
    });
    expect(isSpinning(sourceRow(HANDLE))).toBe(true);
    // A second press is not to be had while it is on its way.
    const again = await openMore(user, HANDLE);
    expect(
      within(again)
        .getByRole("menuitem", { name: /^Check now/ })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    await user.keyboard("{Escape}");
    release();

    await waitFor(() => {
      expect(said(HANDLE)).toBe("Nothing new");
    });
    expect(isSpinning(sourceRow(HANDLE))).toBe(false);
    expect(
      shell.callsTo("repository/check").map(({ body }) => body.sourceId),
    ).toEqual(["repo-writable"]);
  });

  it.each([
    { came: { added: 1 }, says: ["1", "new skill"] },
    { came: { updated: 2 }, says: ["2", "updates"] },
    { came: { removed: 1 }, says: ["1", "deleted"] },
    { came: { waiting: 1 }, says: ["1", "approve"] },
    { came: { added: 3, updated: 2, waiting: 1 }, says: ["3", "2", "1"] },
  ])("says what came: $came", async ({ came, says }) => {
    const shell = shellWith([writableRepository()]);
    shell.onRepositoryCheck = () =>
      answered({
        added: 0,
        updated: 0,
        removed: 0,
        waiting: 0,
        failures: [],
        ...came,
      });
    await openSources(shell, "admin");
    const user = userEvent.setup();

    await pickMore(user, HANDLE, "Check now");

    await waitFor(() => {
      for (const part of says) expect(said(HANDLE)).toContain(part);
    });
  });

  it("shows what came in the list, and takes its word away after a while", async () => {
    const shell = shellWith([writableRepository()]);
    shell.onRepositoryCheck = () => {
      shell.skills = [listedSkill({ skillId: "came" })];
      return answered({
        added: 1,
        updated: 0,
        removed: 0,
        waiting: 0,
        failures: [],
      });
    };
    await openSources(shell, "admin");
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    vi.useFakeTimers({ shouldAdvanceTime: true });

    await pickMore(user, HANDLE, "Check now");
    await waitFor(() => {
      expect(said(HANDLE)).toContain("new skill");
    });
    await act(() => vi.advanceTimersByTimeAsync(20_000));

    expect(said(HANDLE)).toBe("");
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
          return answered({
            added: 0,
            updated: 0,
            removed: 0,
            waiting: 0,
            failures: [failure],
          });
        };
      },
      cause: GITHUB_LIMITS,
      mark: "Couldn't check",
    },
    {
      failure: "Traycer does not answer",
      arrange: (shell: SkillStoreShell) => {
        shell.failing.set("repository/check", { kind: "no_response" });
      },
      cause: UNREACHABLE,
      mark: null,
    },
  ])(
    "says what went wrong, and not what came, when $failure",
    async ({ arrange, cause, mark }) => {
      const shell = shellWith([writableRepository()]);
      arrange(shell);
      await openSources(shell, "admin");
      const user = userEvent.setup();

      await pickMore(user, HANDLE, "Check now");

      const notice = await findNotice("Couldn't check acme/skills.");
      expect(within(notice).getByText(cause)).toBeTruthy();
      await waitFor(() => {
        expect(said(HANDLE)).toBe("");
        expect(
          within(sourceRow(HANDLE)).queryByText("Couldn't check") === null,
        ).toBe(mark === null);
      });
      expect(noticeIsShown("Nothing new")).toBe(false);
    },
  );

  it("keeps the keyboard on the row's menu button while a check runs and after", async () => {
    const shell = shellWith([writableRepository()]);
    const release = shell.hold("repository/check");
    await openSources(shell, "admin");
    const user = userEvent.setup();
    const more = screen.getByRole("button", { name: moreFor(HANDLE) });

    await pickMore(user, HANDLE, "Check now");
    await waitFor(() => {
      expect(shell.callsTo("repository/check")).toHaveLength(1);
      expect(document.activeElement).toBe(more);
    });
    expect(more.hasAttribute("disabled")).toBe(false);
    release();

    await waitFor(() => {
      expect(said(HANDLE)).toBe("Nothing new");
    });
    expect(document.activeElement).toBe(more);
    expect(picker(NEW_FROM_AGENTS)).toBeTruthy();
  });
});
