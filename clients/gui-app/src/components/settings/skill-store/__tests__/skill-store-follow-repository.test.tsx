import "../../../../../__tests__/test-browser-apis";
import { notifyManager } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import type { ScannedRepositorySkill } from "@/lib/skill-store/skill-store-answers";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import { BRANCH_SCAN_SOURCE } from "./skill-repository-import-test-support";
import {
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  answered,
  findListRow,
  findNotice,
  listedSkill,
  mountSkillsPage,
  noticeIsShown,
  searchBoxText,
  unmountSkillsPage,
  whenQueryState,
  type RepositoryRow,
  type ShellAnswer,
} from "./skill-store-test-support";
import {
  FOLLOWED_ALREADY,
  scanned,
  shellFinding,
  findAcmeSkills,
  choice,
  checked,
  addButton,
  addButtonReady,
} from "./follow-repository-test-support";

afterEach(() => {
  vi.useRealTimers();
  unmountSkillsPage();
});

describe("Follow or Import", () => {
  it.each([
    { repository: "one Traycer may propose in", mayPropose: true },
    { repository: "one it may not", mayPropose: false },
  ])(
    "offers both after finding the skills and starts on Follow only for $repository",
    async ({ mayPropose }) => {
      const shell = shellFinding([scanned("deploy", {})], mayPropose);
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const dialog = await findAcmeSkills(user);

      expect(checked(choice(dialog, "Follow"))).toBe(mayPropose);
      expect(checked(choice(dialog, "Import"))).toBe(!mayPropose);
      expect(
        within(dialog).getByText(
          "Git stays the home. Skills update from the repository.",
        ),
      ).toBeTruthy();
      expect(
        within(dialog).getByText("Traycer keeps its own copy."),
      ).toBeTruthy();
      expect(within(dialog).getByText("deploy")).toBeTruthy();
    },
  );

  it("follows every skill but those here already or with a reserved name, names none, and shows them marked in the list with the search cleared", async () => {
    const shell = shellFinding(
      [
        scanned("deploy", {}),
        scanned("review", {}),
        scanned("notes", { alreadyHere: true }),
        scanned("traycer-own", { reserved: true }),
      ],
      true,
    );
    shell.onRepositoryFollow = () => {
      shell.skills = [
        listedSkill({ skillId: "deploy" }),
        listedSkill({ skillId: "review" }),
        listedSkill({ skillId: "notes" }),
      ];
      shell.repositories = [
        { follow: {}, skills: [{ skillId: "deploy" }, { skillId: "review" }] },
      ];
      return answered({ added: 2, sourceId: "source-1" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await user.type(
      await screen.findByRole("searchbox", { name: "Search skills" }),
      "zzz",
    );
    await user.click(screen.getByRole("tab", { name: "Deleted" }));

    const dialog = await findAcmeSkills(user);

    const found = within(dialog).getByLabelText("Skills found");
    // No box, and only the number that comes.
    expect(within(found).queryByRole("checkbox")).toBeNull();
    expect(within(found).getByText("2")).toBeTruthy();
    for (const name of ["deploy", "review", "notes", "traycer-own"])
      expect(within(found).getByText(name)).toBeTruthy();
    expect(within(found).getByText("Already here")).toBeTruthy();
    expect(within(found).getByText("Reserved name")).toBeTruthy();

    const releaseFollow = shell.hold("repository/follow");
    const button = addButton(dialog, 2);
    await user.click(button);
    expect(within(button).getByTestId("pending-spinner")).toBeTruthy();
    expect(
      within(dialog)
        .getByRole("button", { name: "Cancel" })
        .hasAttribute("disabled"),
    ).toBe(true);
    releaseFollow();

    expect(await findNotice("Following acme/skills.")).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
    });
    // Following takes the branch and folder, and no list of names.
    expect(shell.callsTo("repository/follow").map((call) => call.body)).toEqual(
      [
        {
          caller: { as: "person", environmentId: ENVIRONMENT_ID },
          source: {
            owner: "acme",
            repo: "skills",
            ref: "main",
            subpath: "",
          },
          appliesTo: { kind: "environment" },
          mode: "auto_update",
        },
      ],
    );
    expect(shell.callsTo("repository/import")).toEqual([]);
    expect(
      screen
        .getByRole("tab", { name: /^Skills/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(searchBoxText()).toBe("");
    expect(useJustAddedSkillStore.getState().skillIds).toEqual(
      new Set(["deploy", "review"]),
    );
    expect(
      (await findListRow("deploy")).className.includes("skill-row-added"),
    ).toBe(true);
    expect(
      (await findListRow("notes")).className.includes("skill-row-added"),
    ).toBe(false);
  });

  it("stays on Follow until it closes, though the repository already reads as followed", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    const held = { list: () => {}, repositories: () => {} };
    shell.onRepositoryFollow = () => {
      shell.repositories = [{ follow: {}, skills: [] }];
      held.list = shell.hold("list");
      held.repositories = shell.hold("repository/list");
      return answered({ added: 0, sourceId: "source-1" });
    };
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    const readBefore = shell.callsTo("repository/list").length;

    await user.click(addButton(dialog, 1));
    await waitFor(() => {
      expect(shell.callsTo("repository/list").length).toBeGreaterThan(
        readBefore,
      );
    });
    const key = skillStoreQueryKeys.repositories(
      SIGNED_IN_USER,
      ENVIRONMENT_ID,
    );
    // The act ends once the dialog has drawn what the repositories now say: it
    // hears of the answer in a batch of its own, which runs before this one.
    await act(async () => {
      held.repositories();
      await whenQueryState(
        harness,
        key,
        () => harness.queryClient.getQueryState(key)?.fetchStatus === "idle",
      );
      await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    });

    expect(checked(choice(dialog, "Follow"))).toBe(true);
    expect(
      within(within(dialog).getByLabelText("Skills found")).queryByRole(
        "checkbox",
      ),
    ).toBeNull();
    expect(within(dialog).queryByText(FOLLOWED_ALREADY)).toBeNull();

    held.list();
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
    });
  });

  it("follows more skills than one import takes", async () => {
    const shell = shellFinding(
      Array.from({ length: 65 }, (_, index) =>
        scanned(`skill-${String(index + 1)}`, {}),
      ),
      true,
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await findAcmeSkills(user);

    expect(addButton(dialog, 65).hasAttribute("disabled")).toBe(false);
  });

  it("says every skill found is here already, how to follow it all the same, and offers nothing to add", async () => {
    const shell = shellFinding([scanned("notes", { alreadyHere: true })], true);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await findAcmeSkills(user);

    expect(
      within(dialog).getByText(
        "All its skills are here already. Remove them first to follow it.",
      ),
    ).toBeTruthy();
    expect(addButton(dialog, 0).hasAttribute("disabled")).toBe(true);
    // Nothing can come, so the header of the found skills has no number.
    const found = within(dialog).getByRole("group", { name: "Skills found" });
    expect(within(found).queryByText(/^\d/)).toBeNull();

    await user.click(choice(dialog, "Import"));
    expect(
      within(dialog).getByText("All its skills are here already."),
    ).toBeTruthy();
    expect(within(found).queryByText(/^\d/)).toBeNull();
  });

  it.each<{
    readonly when: string;
    readonly skills: readonly ScannedRepositorySkill[];
    readonly truncated: boolean;
    readonly repositories: RepositoryRow[];
    /** What shows that the dialog has drawn this case. */
    readonly shown: string | RegExp;
  }>([
    {
      when: "it is followed already",
      skills: [scanned("notes", { alreadyHere: true })],
      truncated: false,
      repositories: [{ follow: {}, skills: [] }],
      shown: FOLLOWED_ALREADY,
    },
    {
      when: "one skill can still come",
      skills: [scanned("notes", { alreadyHere: true }), scanned("deploy", {})],
      truncated: false,
      repositories: [],
      shown: "deploy",
    },
    {
      when: "the search was cut short",
      skills: [scanned("notes", { alreadyHere: true })],
      truncated: true,
      repositories: [],
      shown: /^Showing the first 500 folders\./,
    },
  ])(
    "does not say every skill is here already when $when",
    async ({ skills, truncated, repositories, shown }) => {
      const shell = new SkillStoreShell();
      shell.repositories = repositories;
      shell.onRepositoryScan = () =>
        answered({
          outcome: "ok",
          source: BRANCH_SCAN_SOURCE,
          truncated,
          mayPropose: true,
          skills,
        });
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const dialog = await findAcmeSkills(user);

      expect(await within(dialog).findByText(shown)).toBeTruthy();
      expect(
        within(dialog).queryByText(/All its skills are here already/),
      ).toBeNull();
    },
  );

  it("says the skills arrive in a minute when none came at once", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () =>
      answered({ added: 0, sourceId: "source-1" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    await user.click(addButton(dialog, 1));

    expect(
      await findNotice("Following acme/skills. Its skills arrive in a minute."),
    ).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
    });
  });

  const FOLLOWED: RepositoryRow = { follow: {}, skills: [] };

  it.each<{
    readonly listed: string;
    readonly repository: RepositoryRow;
    readonly followed: boolean;
  }>([
    {
      listed: "this branch and folder followed",
      repository: { ...FOLLOWED, owner: "Acme", repo: "Skills" },
      followed: true,
    },
    {
      listed: "another branch followed",
      repository: { ...FOLLOWED, ref: "next" },
      followed: false,
    },
    {
      listed: "another folder followed",
      repository: { ...FOLLOWED, subpath: "tools" },
      followed: false,
    },
    {
      listed: "this branch only imported from",
      repository: { follow: null, skills: [] },
      followed: false,
    },
  ])(
    "with $listed, says it is followed already and leaves only Import: $followed",
    async ({ repository, followed }) => {
      const shell = shellFinding([scanned("deploy", {})], true);
      shell.repositories = [repository];
      const { harness } = mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const dialog = await findAcmeSkills(user);
      await waitFor(() => {
        expect(shell.callsTo("repository/list")).not.toEqual([]);
        expect(harness.queryClient.isFetching()).toBe(0);
      });

      expect(checked(choice(dialog, followed ? "Import" : "Follow"))).toBe(
        true,
      );
      expect(within(dialog).queryByText(FOLLOWED_ALREADY) !== null).toBe(
        followed,
      );
      expect(choice(dialog, "Follow").hasAttribute("disabled")).toBe(followed);
      // Import works as for any repository.
      await user.click(choice(dialog, "Import"));
      expect(
        within(dialog).getByRole("checkbox", { name: "deploy" }),
      ).toBeTruthy();
      expect(addButton(dialog, 1).hasAttribute("disabled")).toBe(false);
    },
  );

  it.each([
    {
      why: "GitHub is limiting requests",
      refused: {
        status: 400,
        body: {
          code: "skill_repository_rate_limited",
          error: "GitHub is limiting requests. Try again later.",
        },
      },
      line: "Couldn't follow acme/skills. GitHub is limiting requests. Try again later.",
    },
    {
      why: "it has too many skills",
      refused: {
        status: 400,
        body: {
          code: "skill_repository_too_many_skills",
          error:
            "acme/skills has more than 500 skills. Follow a smaller folder.",
        },
      },
      line: "Couldn't follow acme/skills. acme/skills has more than 500 skills. Follow a smaller folder.",
    },
    {
      why: "it was followed meanwhile",
      refused: {
        status: 409,
        body: {
          code: "skill_source_followed",
          error: "That folder of the repository is already followed",
        },
      },
      line: /^Couldn't follow acme\/skills\. .*followed already\. Its new skills come by themselves\.$/,
    },
  ])(
    "stays open and says why following failed when $why",
    async ({ refused, line }) => {
      const shell = shellFinding([scanned("deploy", {})], true);
      shell.onRepositoryFollow = () => refused;
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await findAcmeSkills(user);

      await user.click(addButton(dialog, 1));

      const reason = await within(dialog).findByText(line);
      expect(reason.getAttribute("role")).toBe("alert");
      expect(noticeIsShown("Couldn't follow acme/skills.")).toBe(false);
      expect(noticeIsShown("Following acme/skills.")).toBe(false);
      await addButtonReady(dialog, 1);
      expect(useJustAddedSkillStore.getState().skillIds.size).toBe(0);
    },
  );

  it("stays open and says following failed when the store gives no cause", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () => ({
      status: 500,
      body: { code: "internal_error" },
    });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    await user.click(addButton(dialog, 1));

    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Couldn't follow acme/skills.",
    );
    await addButtonReady(dialog, 1);
  });

  it.each<{
    readonly followedAlready: string;
    readonly subpath: string;
    readonly other: RepositoryRow;
    readonly follow: ShellAnswer;
    readonly said: string;
  }>([
    {
      // GitHub's own spelling of it, not the one that was typed.
      followedAlready: "another branch",
      subpath: "",
      other: { ...FOLLOWED, owner: "Acme", ref: "next" },
      follow: answered({ added: 0, sourceId: "source-2" }),
      said: "Following acme/skills · main. Its skills arrive in a minute.",
    },
    {
      followedAlready: "another folder",
      subpath: "docs",
      other: { ...FOLLOWED, subpath: "tools" },
      follow: { status: 500, body: { code: "internal_error" } },
      said: "Couldn't follow acme/skills/docs.",
    },
  ])(
    "tells it apart from $followedAlready of it that is followed already",
    async ({ subpath, other, follow, said }) => {
      const shell = new SkillStoreShell();
      shell.onRepositoryScan = () =>
        answered({
          outcome: "ok",
          source: { ...BRANCH_SCAN_SOURCE, subpath },
          truncated: false,
          mayPropose: true,
          skills: [scanned("deploy", {})],
        });
      shell.repositories = [other];
      shell.onRepositoryFollow = () => follow;
      const { harness } = mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await findAcmeSkills(user);
      await waitFor(() => {
        expect(shell.callsTo("repository/list")).not.toEqual([]);
        expect(harness.queryClient.isFetching()).toBe(0);
      });

      await user.click(addButton(dialog, 1));

      expect(await screen.findByText(said)).toBeTruthy();
    },
  );
});

describe("a refused follow beside what the form is on", () => {
  const RATE_LIMITED = {
    status: 400,
    body: {
      code: "skill_repository_rate_limited",
      error: "GitHub is limiting requests. Try again later.",
    },
  };

  it("goes with a choice of Import, and does not come back with Follow", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () => RATE_LIMITED;
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    await user.click(addButton(dialog, 1));
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(
      /^Couldn't follow acme\/skills\. /,
    );
    await addButtonReady(dialog, 1);

    await user.click(choice(dialog, "Import"));
    expect(within(dialog).queryByRole("alert")).toBeNull();

    await user.click(choice(dialog, "Follow"));
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("goes when the follow, its answer lost, turns out to have worked", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () => {
      shell.repositories = [{ follow: {}, skills: [] }];
      throw new Error("The answer was lost on the way back.");
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    await user.click(addButton(dialog, 1));

    expect(await within(dialog).findByText(FOLLOWED_ALREADY)).toBeTruthy();
    expect(checked(choice(dialog, "Import"))).toBe(true);
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(shell.callsTo("repository/follow")).toHaveLength(1);
  });

  it("stays on a form turned to Import because the person is no longer an admin", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () => {
      shell.reviewer = false;
      return { status: 403, body: { code: "skill_reviewer_only" } };
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    await user.click(addButton(dialog, 1));

    await waitFor(() => {
      expect(checked(choice(dialog, "Import"))).toBe(true);
    });
    expect(choice(dialog, "Follow").hasAttribute("disabled")).toBe(true);
    expect(within(dialog).getByRole("alert").textContent).toBe(
      "Couldn't follow acme/skills. Only an admin can do this.",
    );
  });

  // 6, for a follow.
  it("leaves the keyboard on the button that was pressed", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () => RATE_LIMITED;
    const release = shell.hold("repository/follow");
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    const add = addButton(dialog, 1);
    add.focus();
    await user.keyboard("{Enter}");
    // A browser takes the keyboard off a button that is turned off; jsdom does not.
    act(() => dialog.focus());

    release();

    await within(dialog).findByRole("alert");
    await addButtonReady(dialog, 1);
    expect(document.activeElement).toBe(add);
  });
});

// 7. Nothing tells the page when a followed repository's first check is done.
describe("skills that arrive after a follow", () => {
  /** Follows acme/skills on a fake clock, up to the dialog's closing. */
  async function followOnFakeClock(
    shell: SkillStoreShell,
  ): Promise<() => number> {
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    const add = addButton(dialog, 1);
    vi.useFakeTimers();
    fireEvent.click(add);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(shell.callsTo("repository/follow")).toHaveLength(1);
    return () => shell.callsTo("list").length;
  }

  async function pass(milliseconds: number): Promise<void> {
    await act(() => vi.advanceTimersByTimeAsync(milliseconds));
  }

  it("reads the list again after 10, 20, 40, 60 and 90 seconds when none came with it, and shows what has", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () =>
      answered({ added: 0, sourceId: "source-1" });
    const reads = await followOnFakeClock(shell);
    let before = reads();
    shell.skills = [listedSkill({ skillId: "came-later" })];

    // 10, 20, 40, 60 and 90 seconds after the follow.
    for (const seconds of [10, 10, 20, 20, 30]) {
      await pass(seconds * 1000 - 1);
      expect(reads()).toBe(before);
      await pass(1);
      expect(reads()).toBe(before + 1);
      before += 1;
    }
    await pass(0);
    expect(screen.getByRole("button", { name: /^came-later/ })).toBeTruthy();

    await pass(120_000);
    expect(reads()).toBe(before);
  });

  it("does not look again when some came with it", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () =>
      answered({ added: 1, sourceId: "source-1" });
    const reads = await followOnFakeClock(shell);
    const before = reads();

    await pass(120_000);

    expect(reads()).toBe(before);
  });
});

describe("a repository none of whose skills can come", () => {
  it("says so where not all of them are here, with Follow and with Import", async () => {
    const shell = shellFinding(
      [
        scanned("notes", { alreadyHere: true }),
        scanned("traycer-own", { reserved: true }),
      ],
      true,
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    const said = "None of its skills can be added.";

    expect(within(dialog).getByText(said)).toBeTruthy();
    await user.click(choice(dialog, "Import"));
    expect(within(dialog).getByText(said)).toBeTruthy();
  });
});

describe("skills the scan could not read", () => {
  it("stand under the found ones, without a box and not counted, with Follow and with Import", async () => {
    const unreadable = [
      {
        file: "skills/lint/SKILL.md",
        message:
          "The header of skills/lint/SKILL.md is not valid. Put a description with a colon in quotes.",
      },
      {
        file: "skills/ship/SKILL.md",
        message: "skills/ship/SKILL.md is too large to read.",
      },
    ];
    const shell = new SkillStoreShell();
    shell.onRepositoryScan = () =>
      answered({
        outcome: "ok",
        source: BRANCH_SCAN_SOURCE,
        truncated: false,
        mayPropose: true,
        skills: [scanned("deploy", {}), scanned("review", {})],
        unreadable,
      });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    const found = within(dialog).getByRole("group", { name: "Skills found" });
    const expectCountedAboveAndSaidUnderTheFound = () => {
      expect(
        within(found)
          .getByText("2 skills can't be read")
          .compareDocumentPosition(within(found).getByText("deploy")),
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      for (const { message } of unreadable)
        expect(
          within(found)
            .getByText("review")
            .compareDocumentPosition(within(found).getByText(message)),
        ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    };

    expectCountedAboveAndSaidUnderTheFound();
    expect(within(found).queryByRole("checkbox")).toBeNull();
    expect(within(found).getByText("2")).toBeTruthy();
    expect(addButton(dialog, 2)).toBeTruthy();

    await user.click(choice(dialog, "Import"));

    expectCountedAboveAndSaidUnderTheFound();
    // The header's box and one for each found skill.
    expect(within(found).getAllByRole("checkbox")).toHaveLength(3);
    expect(within(found).getByText("2 of 2")).toBeTruthy();
    expect(addButton(dialog, 2)).toBeTruthy();
  });

  it.each<{ readonly unreadable: number; readonly said: string | null }>([
    { unreadable: 1, said: "1 skill can't be read" },
    { unreadable: 0, said: null },
  ])(
    "says at the top how many cannot be read, with Follow and with Import: $unreadable",
    async ({ unreadable, said }) => {
      const shell = new SkillStoreShell();
      shell.onRepositoryScan = () =>
        answered({
          outcome: "ok",
          source: BRANCH_SCAN_SOURCE,
          truncated: false,
          mayPropose: true,
          skills: [scanned("deploy", {})],
          unreadable: Array.from({ length: unreadable }, () => ({
            file: "skills/ship/SKILL.md",
            message: "skills/ship/SKILL.md is too large to read.",
          })),
        });
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await findAcmeSkills(user);
      const found = within(dialog).getByRole("group", { name: "Skills found" });
      // Not the reason at the end of the list, which says "too large to read".
      const atTheTop = () =>
        within(found).queryByText(/can't be read$/)?.textContent ?? null;

      expect(atTheTop()).toBe(said);
      await user.click(choice(dialog, "Import"));
      expect(atTheTop()).toBe(said);
    },
  );
});

describe("the box over the found skills", () => {
  it("keeps the keyboard while it ticks and clears them all", async () => {
    const shell = shellFinding(
      [scanned("deploy", {}), scanned("review", {})],
      false,
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    const found = within(dialog).getByRole("group", { name: "Skills found" });
    const box = (name: "Select all" | "Clear selection") =>
      within(found).getByRole("checkbox", { name });
    await user.click(box("Clear selection"));
    box("Select all").focus();

    await user.keyboard(" ");

    expect(document.activeElement).toBe(box("Clear selection"));
    expect(addButton(dialog, 2)).toBeTruthy();

    await user.keyboard(" ");

    expect(document.activeElement).toBe(box("Select all"));
    expect(addButton(dialog, 0)).toBeTruthy();
  });
});
