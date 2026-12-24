import "../../../../../__tests__/test-browser-apis";
import { notifyManager } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { toast, Toaster } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  mountTeamPage,
  poolSource,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { AddSkillDialog } from "@/components/settings/skill-store/add-skill-dialog";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import type { ScannedRepositorySkill } from "@/lib/skill-store/skill-store-answers";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import {
  BRANCH_SCAN_SOURCE,
  openAddSkillDialog,
  submitRepoInput,
} from "./skill-repository-import-test-support";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  answered,
  botRow,
  chooseMode,
  dropFiles,
  environmentRow,
  findListRow,
  findNotice,
  labeledModeSelectOf,
  listedSkill,
  modeValue,
  mountSkillsPage,
  noticeIsShown,
  searchBoxText,
  signInAsPerson,
  unmountSkillsPage,
  whenQueryState,
  type RepositoryRow,
} from "./skill-store-test-support";

afterEach(() => {
  vi.useRealTimers();
  unmountSkillsPage();
});

const FOLLOWED_ALREADY =
  "acme/skills is followed already. Its new skills come by themselves.";
const COULD_NOT_SET_NEW_SKILLS =
  "Couldn't set where new skills go. Set it in Settings.";
const TICK = "New skills become pull requests here";

function scanned(
  name: string,
  left: { readonly alreadyHere?: boolean; readonly reserved?: boolean },
): ScannedRepositorySkill {
  return {
    name,
    description: `Instructions for ${name}.`,
    path: `skills/${name}`,
    alreadyHere: false,
    reserved: false,
    ...left,
  };
}

/** A shell whose scan finds `skills` in acme/skills, where Traycer may propose or may not. */
function shellFinding(
  skills: readonly ScannedRepositorySkill[],
  mayPropose: boolean,
): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.onRepositoryScan = () =>
    answered({
      outcome: "ok",
      source: BRANCH_SCAN_SOURCE,
      truncated: false,
      mayPropose,
      skills,
    });
  return shell;
}

/** Add skill on the team's page, with acme/skills found. */
async function findAcmeSkills(user: UserEvent): Promise<HTMLElement> {
  const dialog = await openAddSkillDialog(user);
  await submitRepoInput(user, dialog, "acme/skills");
  await within(dialog).findByRole("radiogroup", { name: "Follow or import" });
  return dialog;
}

function choice(dialog: HTMLElement, name: "Follow" | "Import"): HTMLElement {
  return within(dialog).getByRole("radio", { name });
}

function checked(element: HTMLElement): boolean {
  return element.getAttribute("aria-checked") === "true";
}

function addButton(dialog: HTMLElement, count: number): HTMLElement {
  return within(dialog).getByRole("button", {
    name: count === 1 ? "Add 1 skill" : `Add ${String(count)} skills`,
  });
}

/** The button to add `count` skills, once a write that failed has given it back. */
async function addButtonReady(
  dialog: HTMLElement,
  count: number,
): Promise<void> {
  await waitFor(() => {
    expect(addButton(dialog, count).hasAttribute("disabled")).toBe(false);
  });
}

async function optionsOfSetting(
  user: UserEvent,
  dialog: HTMLElement,
): Promise<(string | null)[]> {
  await user.click(labeledModeSelectOf(dialog, "Skill setting"));
  const options = screen
    .getAllByRole("option")
    .map((option) => option.textContent);
  await user.keyboard("{Escape}");
  return options;
}

function settingOf(dialog: HTMLElement): string {
  return modeValue(labeledModeSelectOf(dialog, "Skill setting"));
}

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

  it("reads the list again after 10, 20, 40 and 60 seconds when none came with it, and shows what has", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () =>
      answered({ added: 0, sourceId: "source-1" });
    const reads = await followOnFakeClock(shell);
    let before = reads();
    shell.skills = [listedSkill({ skillId: "came-later" })];

    // 10, 20, 40 and 60 seconds after the follow.
    for (const seconds of [10, 10, 20, 20]) {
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
    const expectUnderTheFound = () => {
      for (const { message } of unreadable)
        expect(
          within(found)
            .getByText("review")
            .compareDocumentPosition(within(found).getByText(message)),
        ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    };

    expectUnderTheFound();
    expect(within(found).queryByRole("checkbox")).toBeNull();
    expect(within(found).getByText("2")).toBeTruthy();
    expect(addButton(dialog, 2)).toBeTruthy();

    await user.click(choice(dialog, "Import"));

    expectUnderTheFound();
    // The header's box and one for each found skill.
    expect(within(found).getAllByRole("checkbox")).toHaveLength(3);
    expect(within(found).getByText("2 of 2")).toBeTruthy();
    expect(addButton(dialog, 2)).toBeTruthy();
  });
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

describe("the one setting and who gets the skills", () => {
  it("offers Auto-update, agents propose and Frozen with Follow, and goes back to each choice's start on a switch", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.newSkillsMode = "supervised";
    shell.onRepositoryImport = () =>
      answered({ outcome: "imported", skills: [], skipped: [] });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    expect(settingOf(dialog)).toBe("Auto-update");
    expect(await optionsOfSetting(user, dialog)).toEqual([
      expect.stringMatching(/^Auto-update(?!, agents)/),
      expect.stringMatching(/^Auto-update, agents propose/),
      expect.stringMatching(/^Frozen/),
    ]);
    await chooseMode(user, dialog, "Skill setting", "Frozen");

    await user.click(choice(dialog, "Import"));
    expect(settingOf(dialog)).toBe("Auto-update");
    await chooseMode(user, dialog, "Skill setting", "Supervised");

    await user.click(choice(dialog, "Follow"));
    expect(settingOf(dialog)).toBe("Auto-update");

    await user.click(choice(dialog, "Import"));
    await chooseMode(user, dialog, "Skill setting", "Supervised");
    await user.click(addButton(dialog, 1));

    await waitFor(() => {
      expect(
        shell.callsTo("repository/import").map((call) => call.body),
      ).toMatchObject([{ mode: "supervised" }]);
    });
  });

  it("starts Follow on agents proposing where new skills say so for a followed one, and sends that", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.followedSkillsPropose = true;
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    expect(settingOf(dialog)).toBe("Auto-update, agents propose");
    await user.click(addButton(dialog, 1));

    await waitFor(() => {
      expect(
        shell.callsTo("repository/follow").map((call) => call.body),
      ).toMatchObject([{ mode: "auto_update", agentsPropose: true }]);
    });
  });

  it("offers no proposing and no pull request tick where Traycer may not propose", async () => {
    const shell = shellFinding([scanned("deploy", {})], false);
    shell.followedSkillsPropose = true;
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    await user.click(choice(dialog, "Follow"));

    expect(settingOf(dialog)).toBe("Auto-update");
    expect(await optionsOfSetting(user, dialog)).toEqual([
      expect.stringMatching(/^Auto-update(?!, agents)/),
      expect.stringMatching(/^Frozen/),
    ]);
    expect(within(dialog).queryByRole("checkbox", { name: TICK })).toBeNull();
  });

  it("sends who gets them as chosen, to Follow and to Import", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.places = [
      environmentRow(ACME_PLACE),
      botRow("task-release", "chat-release", "Release bot", ACME_PLACE),
    ];
    shell.onRepositoryFollow = () => ({ status: 500, body: {} });
    shell.onRepositoryImport = () => ({ status: 500, body: {} });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    await user.click(
      within(dialog).getByRole("button", { name: "Applies to All of Acme" }),
    );
    const panel = await screen.findByRole("dialog", { name: "Applies to" });
    await user.click(
      await within(panel).findByRole("checkbox", { name: "Release bot" }),
    );
    await user.click(within(panel).getByRole("button", { name: "Apply" }));
    expect(
      await within(dialog).findByRole("button", {
        name: "Applies to Only Release bot",
      }),
    ).toBeTruthy();

    await user.click(addButton(dialog, 1));
    await within(dialog).findByText("Couldn't follow acme/skills.");
    await addButtonReady(dialog, 1);
    await user.click(choice(dialog, "Import"));
    await user.click(addButton(dialog, 1));
    await within(dialog).findByText("Couldn't import these skills.");

    const chosen = {
      appliesTo: {
        kind: "only",
        places: [
          { kind: "bot", taskId: "task-release", chatId: "chat-release" },
        ],
      },
    };
    expect(
      shell.callsTo("repository/follow").map((call) => call.body),
    ).toMatchObject([chosen]);
    expect(
      shell.callsTo("repository/import").map((call) => call.body),
    ).toMatchObject([chosen]);
  });

  it("shows a member Follow off, saying only an admin can, with Import chosen and no tick", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.reviewer = false;
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    expect(choice(dialog, "Follow").hasAttribute("disabled")).toBe(true);
    expect(checked(choice(dialog, "Import"))).toBe(true);
    expect(within(dialog).queryByRole("checkbox", { name: TICK })).toBeNull();
    expect(
      within(dialog).getByRole("checkbox", { name: "deploy" }),
    ).toBeTruthy();
    await user.hover(within(dialog).getByText("Follow"));
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      "Only an admin can follow a repository.",
    );
  });
});

describe("New skills become pull requests here", () => {
  it("is off at first and only with Follow, and left off changes nothing about new skills", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    expect(checked(within(dialog).getByRole("checkbox", { name: TICK }))).toBe(
      false,
    );
    await user.click(choice(dialog, "Import"));
    expect(within(dialog).queryByRole("checkbox", { name: TICK })).toBeNull();
    await user.click(choice(dialog, "Follow"));
    await user.click(addButton(dialog, 1));

    await findNotice("Following acme/skills. Its skills arrive in a minute.");
    expect(shell.callsTo("new-skills")).toEqual([]);
  });

  it("ticked, has new skills raised in the repository followed, so that the next upload is a pull request", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.newSkillsMode = "supervised";
    shell.onRepositoryFollow = () => {
      shell.repositories = [{ follow: {}, mayPropose: true, skills: [] }];
      return answered({ added: 0, sourceId: "source-1" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    await user.click(within(dialog).getByRole("checkbox", { name: TICK }));
    await user.click(addButton(dialog, 1));

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
    });
    // The mode new skills start on is kept.
    expect(shell.callsTo("new-skills").map((call) => call.body)).toEqual([
      {
        caller: { as: "person", environmentId: ENVIRONMENT_ID },
        mode: "supervised",
        createdIn: { sourceId: "source-1", folder: null },
      },
    ]);
    expect(noticeIsShown(COULD_NOT_SET_NEW_SKILLS)).toBe(false);

    const next = await openAddSkillDialog(user);
    dropFiles(next, [
      new File(
        ["---\nname: by-hand\ndescription: Mine.\n---\nSteps.\n"],
        "SKILL.md",
      ),
    ]);
    expect(
      await within(next).findByText("Becomes a pull request in acme/skills."),
    ).toBeTruthy();
    expect(within(next).queryByRole("button", { name: "Add" })).toBeNull();
  });

  it.each<{
    readonly said: string;
    readonly scan: { readonly isPublic?: boolean | null };
    readonly described: string | null;
  }>([
    {
      said: "is public",
      scan: { isPublic: true },
      described: "This repository is public.",
    },
    {
      said: "is not known to be either",
      scan: { isPublic: null },
      described: null,
    },
    {
      said: "comes from a server that does not say",
      scan: {},
      described: null,
    },
  ])(
    "describes the tick by what it means for a repository that $said",
    async ({ scan, described }) => {
      const shell = new SkillStoreShell();
      shell.onRepositoryScan = () =>
        answered({
          outcome: "ok",
          source: BRANCH_SCAN_SOURCE,
          truncated: false,
          mayPropose: true,
          ...scan,
          skills: [scanned("deploy", {})],
        });
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const dialog = await findAcmeSkills(user);

      const tick = within(dialog).getByRole("checkbox", { name: TICK });
      const description = document.getElementById(
        tick.getAttribute("aria-describedby") ?? "",
      );
      expect(description?.textContent ?? null).toBe(described);
      expect(
        within(dialog).queryByText("This repository is public.") !== null,
      ).toBe(described !== null);
    },
  );

  it("tells another account nothing of a follow whose new skills setting failed", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () =>
      answered({ added: 1, sourceId: "source-1" });
    shell.failing.set("new-skills", {
      kind: "answered",
      status: 500,
      text: null,
    });
    const release = shell.hold("new-skills");
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    await user.click(within(dialog).getByRole("checkbox", { name: TICK }));
    await user.click(addButton(dialog, 1));
    await waitFor(() => {
      expect(shell.callsTo("new-skills")).toHaveLength(1);
    });
    const [follow] = harness.queryClient
      .getMutationCache()
      .findAll({ status: "pending" });

    await act(async () => {
      await harness.auth.signOut();
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "user-other",
          userName: "Other",
          email: "other@example.test",
        },
        contextMetadata: { userId: "user-other", username: "other" },
      });
    });
    release();
    await waitFor(() => {
      expect(follow.state.status).not.toBe("pending");
    });
    // Raised after the follow ended, so whatever it raised is drawn by now.
    act(() => {
      toast.info("after the follow");
    });
    await findNotice("after the follow");

    expect(noticeIsShown("Following acme/skills.")).toBe(false);
    expect(noticeIsShown(COULD_NOT_SET_NEW_SKILLS)).toBe(false);
  });

  it("closes as after following and says to set it in Settings when setting it fails", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.failing.set("new-skills", {
      kind: "answered",
      status: 500,
      text: null,
    });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    await user.click(within(dialog).getByRole("checkbox", { name: TICK }));
    await user.click(addButton(dialog, 1));

    expect(await findNotice(COULD_NOT_SET_NEW_SKILLS)).toBeTruthy();
    expect(
      noticeIsShown("Following acme/skills. Its skills arrive in a minute."),
    ).toBe(true);
    expect(noticeIsShown("Couldn't follow acme/skills.")).toBe(false);
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
    });
  });
});

describe("Add skill opened to import more of a repository", () => {
  const LINK = "https://github.com/acme/skills/tree/main/skills";
  const HERE = 12;
  const NAMES = Array.from(
    { length: 40 },
    (_, index) => `skill-${String(index + 1).padStart(2, "0")}`,
  );

  /** The dialog on its own, as Settings opens it on a repository's row. */
  function mountOnRepository(shell: SkillStoreShell): void {
    const harness = mountTeamPage(poolSource("admin"), {});
    shell.environmentId = ENVIRONMENT_ID;
    signInAsPerson(harness, shell);
    render(
      <harness.Wrapper>
        <RunnerHostProvider runnerHost={harness.runnerHost}>
          <AddSkillDialog
            environment={ACME_PLACE}
            repository={LINK}
            onAdded={() => undefined}
            onClose={() => undefined}
          />
          <Toaster />
        </RunnerHostProvider>
      </harness.Wrapper>,
    );
  }

  it("looks the repository up itself and starts on it, Import with no choice, the rest ticked", async () => {
    const shell = shellFinding(
      NAMES.map((name, index) => scanned(name, { alreadyHere: index < HERE })),
      true,
    );
    const releaseScan = shell.hold("repository/scan");
    mountOnRepository(shell);
    const user = userEvent.setup();
    const dialog = await screen.findByRole("dialog", { name: "Add skill" });

    const link = within(dialog).getByLabelText("From a repository");
    await waitFor(() => {
      expect(link.hasAttribute("disabled")).toBe(true);
    });
    expect(link).toHaveProperty("value", LINK);
    expect(
      within(
        within(dialog).getByRole("button", { name: "Find skills" }),
      ).getByTestId("pending-spinner"),
    ).toBeTruthy();
    releaseScan();

    const found = await within(dialog).findByLabelText("Skills found");
    expect(
      within(dialog).queryByRole("radiogroup", { name: "Follow or import" }),
    ).toBeNull();
    // The header's box comes first.
    const boxes = within(found).getAllByRole("checkbox").slice(1);
    expect(boxes.map(checked)).toEqual(NAMES.map((_, index) => index >= HERE));
    expect(within(found).getAllByText("Already here")).toHaveLength(HERE);
    expect(shell.callsTo("repository/scan").map((call) => call.body)).toEqual([
      {
        caller: { as: "person", environmentId: ENVIRONMENT_ID },
        input: LINK,
      },
    ]);

    await user.click(addButton(dialog, 28));
    await waitFor(() => {
      expect(
        shell.callsTo("repository/import").map((call) => call.body),
      ).toMatchObject([{ skillNames: NAMES.slice(HERE), mode: "auto_update" }]);
    });
    expect(shell.callsTo("repository/follow")).toEqual([]);
  });

  it("says what a search says when the repository cannot be read", async () => {
    const shell = new SkillStoreShell();
    shell.onRepositoryScan = () =>
      answered({
        outcome: "unreadable",
        owner: "acme",
        repo: "skills",
        canConnect: false,
      });
    mountOnRepository(shell);
    const dialog = await screen.findByRole("dialog", { name: "Add skill" });

    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Traycer can't see this repository. If it is private, ask an admin to connect it.",
    );
  });
});
